<template>
  <div
    class="modal-overlay"
    :class="{ 'page-mode': pageMode, 'mode-edit': mode === 'edit', ...overlayClass }"
    :style="pageMode ? undefined : { zIndex: overlayZ }"
    @click.self="onBackdrop"
    @pointerdown="raiseOnPress(modalStackId, $event)"
  >
    <div class="modal-content" :class="boxClass" ref="windowEl">
      <!-- Header -->
      <div class="modal-header" v-drag-handle="dragEnabled">
        <div class="modal-header-left">
          <button v-if="pageMode" class="back-to-list-btn" @click="$emit('backToList')" :title="t('views.issueDetail.backToList')">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('chevron-left')"></svg>
          </button>
          <button v-if="prevIssueCode" class="back-to-parent-btn back-to-prev-btn" @click="goBackIssue" :title="t('views.issueDetailModal.backToIssue', { code: prevIssueCode })">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-left')"></svg>
            <span class="back-to-parent-code">{{ prevIssueCode }}</span>
          </button>
          <button v-if="currentIssue.parentId && parentIssue" class="back-to-parent-btn" @click="openParentIssue" :title="t('views.issueDetailModal.parentIssue') + ': ' + parentIssue.code">
            <span class="back-to-parent-code">{{ parentIssue.code }}</span>
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-left')"></svg>
          </button>
          <input v-if="mode === 'edit'" v-model="editCode" class="issue-code-edit" />
          <span v-else class="issue-code issue-code-copy" @click="copyCode" :title="codeCopied ? t('views.issueDetailModal.copiedMark') : t('views.issueDetailModal.copyCode')">{{ currentIssue.code }}<span v-if="codeCopied" class="copy-tip">{{ t('views.issueDetailModal.copied') }}</span></span>
          <span v-if="mode === 'view'" class="pill pill-lg" :style="typeHexMap[currentIssue.type] ? { background: typeHexMap[currentIssue.type] + '18', color: typeHexMap[currentIssue.type] } : {}"><svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="typeIcon(currentIssue.type)"></svg>{{ typeLabelMap[currentIssue.type] }}</span>
        </div>
        <!-- 에이전트로 다듬기, in the edit window's own header (RLY-5-107), centred (RLY-5-108). The form below is the
             inline one and has no header of its own; it is told not to draw a second button. -->
        <button
          v-if="mode === 'edit' && draftAvailable"
          class="header-btn dm-agent-draft-btn"
          :disabled="draftRunning"
          :title="t('views.issueRegisterModal.agentDraft.hint')"
          data-test="agent-draft"
          @click="registerModalRef?.runDraft()"
        >
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" :class="{ 'dm-agent-spin': draftRunning }" v-html="actionIcon(draftRunning ? 'refresh' : 'sparkles')"></svg>
          {{ draftRunning ? t('views.issueRegisterModal.agentDraft.running') : t('views.issueRegisterModal.agentDraft.button') }}
        </button>
        <!-- Agent run + conversation, centred in the header like 에이전트로 다듬기 above (edit mode). -->
          <AgentActions
            class="dm-agent-center"
            v-if="mode === 'view' && !readOnly"
            :issue="{ id: currentIssue.id, code: currentIssue.code, title: currentIssue.title, description: currentIssue.description, type: currentIssue.type, status: currentIssue.status, parentId: currentIssue.parentId }"
            :parent="parentIssue ? { code: parentIssue.code, title: parentIssue.title } : null"
            :comments="agentCommentList"
          />
        <div class="modal-header-right">
          <button v-if="!isMobile" class="refresh-btn" :class="{ spinning: refreshing }" @click="refresh" :title="t('common.refresh')">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('refresh')"></svg>
          </button>
          <button class="header-btn" @click="copyIssueLink" :title="linkCopied ? t('views.issueDetailModal.copiedMark') : t('views.issueDetailModal.copyLink')">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('link')"></svg>
            <span class="hb-label">{{ linkCopied ? t('views.issueDetailModal.copied') : t('views.issueDetailModal.link') }}</span>
          </button>
          <!-- IST-89-1: .itk / PDF export. CRM issues wait for the CRM stage of the transfer. -->
          <button v-if="!isMobile && mode === 'view' && !readOnly && currentIssue.code && !isCrmIssue" class="header-btn" :title="t('views.issueTransfer.exportAction')" @click="exportOpen = true">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('download')"></svg>
            <span class="hb-label">{{ t('views.issueTransfer.exportAction') }}</span>
          </button>
          <!-- AIW-4-4: server-side agent actions. Unlike AgentActions above, these need no local
               runner, so they are available in a browser too. -->
          <IssueAgentActions
            v-if="!isMobile && mode === 'view' && !readOnly && currentIssue.code"
            :issue-code="currentIssue.code"
          />
          <button v-if="mode === 'view' && canEdit" class="header-btn header-btn-primary" @click="mode = 'edit'">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
            {{ t('views.issueDetailModal.editIssue') }}
          </button>
          <!-- IST-72: signed-in but not allowed to edit — say why the edit/delete buttons are missing. -->
          <span v-else-if="mode === 'view' && !readOnly" class="view-only-hint" :title="t('views.issueDetailModal.viewOnlyHint')" data-test="issue-view-only">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('lock')"></svg>
            <span class="hb-label">{{ t('views.issueDetailModal.viewOnly') }}</span>
          </span>
          <button v-if="mode === 'edit'" class="header-btn" @click="exitEditMode()">{{ t('common.cancel') }}</button>
          <button v-if="!isMobile && mode === 'view' && canDelete" class="header-btn header-btn-danger" :disabled="busy.is('delete')" @click="onDelete">
            <BusySlot :state="busy.state('delete')"><svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg></BusySlot>
            <span class="hb-label">{{ t('common.delete') }}</span>
          </button>
          <!-- Mobile: the row fits three boxes, so everything past 링크/수정 moves in here. -->
          <div v-if="isMobile && mode === 'view'" class="hdr-more" @click.stop>
            <button class="refresh-btn" :title="t('common.more')" @click="moreOpen = !moreOpen">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('more-vertical')"></svg>
            </button>
            <div v-if="moreOpen" class="hdr-more-menu">
              <button type="button" class="dropdown-item" @click="moreOpen = false; refresh()">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('refresh')"></svg>
                {{ t('common.refresh') }}
              </button>
              <IssueAgentActions
                v-if="!readOnly && currentIssue.code"
                class="hdr-more-agent"
                :issue-code="currentIssue.code"
              />
              <button v-if="canDelete" type="button" class="dropdown-item hdr-more-danger" @click="moreOpen = false; onDelete()">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
                {{ t('common.delete') }}
              </button>
            </div>
          </div>
          <button v-if="!readOnly" class="refresh-btn view-mode-btn" @click="toggleViewMode" :title="pageMode ? t('views.issueDetailModal.openAsPopup') : t('views.issueDetailModal.openAsPage')">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(pageMode ? 'minimize' : 'external-link')"></svg>
          </button>
          <!-- Full screen within the popup, like the conversation windows (IST-57). 페이지로 보기 above
               leaves the popup for the issue page; this keeps it a window. -->
          <button
            v-if="!pageMode && !isMobile"
            class="refresh-btn"
            data-test="issue-popup-expand"
            :title="expanded ? t('views.issueDetailModal.shrink') : t('views.issueDetailModal.expand')"
            @click="toggleExpand"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(expanded ? 'minimize' : 'maximize')"></svg>
          </button>
          <button v-if="!pageMode" type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
      </div>

      <div class="modal-split" ref="splitRef" :class="{ 'right-collapsed': rightCollapsed }">
        <!-- Left: Detail / Edit -->
        <div class="modal-left">
          <!-- View -->
          <div v-if="mode === 'view'" class="modal-body">
            <IssueDetailContent
              ref="contentRef"
              :issue="currentIssue"
              @filter-tag="onContentFilterTag"
              @open-parent="onContentOpenParent"
              @open-sub-issue="onOpenSubIssue"
              @navigate-issue-by-code="onNavigateIssueByCode"
            />

            <!-- mobile tab -->
            <div class="mobile-tab-bar">
              <button class="mobile-tab" :class="{ active: mobileTab === 'comments' }" @click="mobileTab = 'comments'">{{ t('views.issueDetailModal.tabComments') }} <span class="mobile-tab-count">{{ (currentIssue.comments || []).length }}</span></button>
              <button class="mobile-tab" :class="{ active: mobileTab === 'history' }" @click="mobileTab = 'history'">{{ t('views.issueDetailModal.tabHistory') }} <span class="mobile-tab-count">{{ sortedActivities.length }}</span></button>
            </div>

            <!-- mobile history (shown when tab selected) -->
            <div v-if="mobileTab === 'history'" class="mobile-history-section">
              <div v-if="!sortedActivities.length" class="ui-empty history-empty">{{ t('views.issueDetailModal.noHistory') }}</div>
              <div v-for="act in sortedActivities" :key="'m-' + act.id" class="history-item">
                <div class="history-icon" :class="act.type">
                  <svg v-if="act.type === 'created'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('plus')"></svg>
                  <svg v-else-if="act.type === 'status_changed'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('history')"></svg>
                  <svg v-else-if="act.type === 'assigned'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="notificationIcon('assigned')"></svg>
                  <svg v-else-if="act.type === 'release_linked'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('link')"></svg>
                <svg v-else-if="act.type.startsWith('agent_')" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('sparkles')"></svg>
                  <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('edit')"></svg>
                </div>
                <div class="history-content">
                  <div class="history-top">
                    <span class="history-desc history-desc-top">{{ renderActivity(act) }}<ActivityAgentRefs :act="act" /></span>
                    <span class="history-time history-time-click" :title="act.timestamp" role="button" @click="toggleTime(act.id)">{{ expandedTimes.has(act.id) ? fullTime(act.timestamp) : formatRelative(act.timestamp) }}</span>
                  </div>
                  <div v-if="act.user" class="history-actor"><UserAvatar :id="actorId(act)" :name="act.user" :color="getCommentColor(actorId(act))" :fallback-letter="(act.user || '?').charAt(0)" :size="18" class="history-actor-ava" @click="goToUser(act.userId, act.user)" /><span class="history-user history-user-link" @click="goToUser(act.userId, act.user)">{{ act.user }}</span></div>
                </div>
              </div>
            </div>

            <!-- comment list -->
            <div class="comments-section" :class="{ 'mobile-hidden': mobileTab !== 'comments' }">
              <div class="comments-header">{{ t('views.issueDetailModal.comments') }} <span class="comments-count">{{ (currentIssue.comments || []).length }}</span></div>
              <div v-if="!sortedComments.length" class="ui-empty comments-empty">{{ t('issue.noComments') }}</div>
              <div v-for="c in sortedComments" :key="c.id" class="comment-item">
                <UserAvatar :id="c.userId" :name="c.userName" :color="getCommentColor(c.userId)" :size="28" :fallback-letter="c.userName?.charAt(0) || '?'" class="comment-avatar comment-avatar-link" :title="c.userName" @click="goToProfile(c.userId)" />
                <div class="comment-body">
                  <div class="comment-meta">
                    <strong class="comment-user-link" @click.stop="goToUser(c.userId, c.userName)">{{ c.userName }}</strong>
                    <span v-if="c.importedMarker" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')">{{ t('views.issueTransfer.imported') }}</span>
                    <span>{{ formatRelative(c.createdAt) }}{{ c.updatedAt ? ` (${t('views.issueDetailModal.edited')})` : '' }}</span>
                    <span v-if="isMyComment(c.userId)" class="comment-actions">
                      <button class="comment-action-btn" @click="startEditComment(c)">
                        <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('edit')"></svg>
                        {{ t('views.issueDetailModal.editComment') }}
                      </button>
                      <button class="comment-action-btn danger" :disabled="removeCommentBusy === c.id" @click="removeComment(c.id)"><BusySlot :state="removeCommentBusy === c.id" :size="10">{{ t('common.delete') }}</BusySlot></button>
                    </span>
                  </div>
                  <div v-if="editingCommentId === c.id" v-file-drop="onEditCommentDrop" class="comment-edit-area">
                    <textarea ref="editCommentTextarea" v-model="editingCommentText" :rows="editCommentRows" class="comment-textarea" @input="autoResizeEditTextarea" @paste="onEditCommentPaste"></textarea>
                    <div v-if="editingCommentNewFiles.length" class="dp-comment-pending">
                      <span v-for="(f, i) in editingCommentNewFiles" :key="i" class="cmt-att-chip">
                        <span>{{ f.name }}</span>
                        <button type="button" class="cmt-att-remove" @click="removeEditingNewFile(i)" :title="t('views.issueDetailModal.removeAttachment')">&times;</button>
                      </span>
                    </div>
                    <div v-if="editingCommentAttachments.length" class="dp-comment-attachments">
                      <template v-for="att in editingCommentAttachments" :key="att.id">
                        <span v-if="isImageAttachment(att)" class="cmt-att-thumb-wrap">
                          <a class="cmt-att-thumb" @click.prevent="openCommentAttachment(c.id, att)" :title="att.fileName">
                            <img v-if="commentThumbs[att.id]" :src="commentThumbs[att.id]" :alt="att.fileName" />
                          </a>
                          <button type="button" class="cmt-att-thumb-remove cmt-att-thumb-remove-edit" @click.stop="removeEditingAttachment(att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                        </span>
                        <span v-else class="cmt-att-chip">
                          <a class="cmt-att-chip-link" @click.prevent="openCommentAttachment(c.id, att)">
                            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('attach')"></svg>
                            <span>{{ att.fileName }}</span>
                          </a>
                          <button type="button" class="cmt-att-remove" @click.stop="removeEditingAttachment(att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                        </span>
                      </template>
                    </div>
                    <div class="comment-edit-btns">
                      <button class="comment-submit" :disabled="(!editingCommentText.trim() && !editingCommentAttachments.length && !editingCommentNewFiles.length) || editCommentSaving" @click="saveEditComment(c.id)">
                        <BusySlot :state="editCommentSaving" :size="11"><svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg></BusySlot>
                        {{ t('common.save') }}
                      </button>
                      <button class="comment-cancel" @click="cancelEditComment">{{ t('common.cancel') }}</button>
                    </div>
                  </div>
                  <div v-else class="comment-content" v-html="renderMention(c.content)" @click="onMentionClick"></div>
                  <div v-if="(c as any).attachments?.length" class="dp-comment-attachments">
                    <template v-for="att in (c as any).attachments" :key="att.id">
                      <span v-if="isImageAttachment(att)" class="cmt-att-thumb-wrap">
                        <a class="cmt-att-thumb" @click.prevent="openCommentAttachment(c.id, att)" :title="att.fileName">
                          <img v-if="commentThumbs[att.id]" :src="commentThumbs[att.id]" :alt="att.fileName" />
                        </a>
                        <button v-if="isMyComment(c.userId)" type="button" class="cmt-att-thumb-remove" @click.stop="removeCommentAttachment(c, att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                      </span>
                      <span v-else class="cmt-att-chip">
                        <a class="cmt-att-chip-link" @click.prevent="openCommentAttachment(c.id, att)">
                          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('attach')"></svg>
                          <span>{{ att.fileName }}</span>
                        </a>
                        <button v-if="isMyComment(c.userId)" type="button" class="cmt-att-remove" @click.stop="removeCommentAttachment(c, att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                      </span>
                    </template>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <!-- Edit -->
          <div v-else class="modal-body">
            <!-- CRM tickets are edited through their own intake form. It mounts inline in this edit
                 host rather than as a separate overlay, so it follows popup/page mode as-is. -->
            <CrmTicketFormModal v-if="isCrmIssue" :issue="currentIssue" :project-id="currentIssue.projectId" :inline="true" @close="onEditHostClose()" @saved="onEditHostClose()" />
            <IssueRegisterModal v-else ref="registerModalRef" :issue="currentIssue" :inline="true" :draft-button-in-host="true" @close="exitEditMode()" @save="onSave" />
          </div>

          <!-- comment input (fixed at bottom) -->
          <div v-if="mode === 'view'" class="comment-input-fixed">
            <!-- One card, like the agent conversation's composer (IST-7). -->
            <div v-file-drop="!readOnly && onCommentDrop" class="cmt-composer" :class="{ 'is-disabled': readOnly }">
              <div v-if="commentFiles.length" class="dp-comment-pending">
                <span v-for="(f, i) in commentFiles" :key="i" class="cmt-att-chip">
                  <span>{{ f.name }}</span>
                  <button type="button" class="cmt-att-remove" @click="removeCommentFile(i)" :title="t('views.issueDetailModal.removeAttachment')">&times;</button>
                </span>
              </div>
              <div class="cmt-composer-row">
              <UserAvatar :id="authStore.currentUser?.userId || ''" :name="authStore.currentUser?.name || ''" :size="24" :fallback-letter="authStore.currentUser?.name?.charAt(0) || '?'" class="comment-avatar" />
              <div class="mention-wrap">
                <textarea ref="commentTextarea" v-model="commentText" rows="1" :placeholder="t('views.issueDetailModal.commentPlaceholder')" class="cmt-composer-input" @input="onCommentTextareaInput" @keydown="onCommentKeydown" @paste="onCommentPaste"></textarea>
                <MentionDropdown :open="mentionOpen" :items="mentionFiltered" :active-index="mentionIdx" @select="selectMention" />
              </div>
              </div>
              <div class="cmt-composer-bar">
                <label class="cmt-composer-icon" :class="{ 'is-disabled': readOnly }" :title="t('views.issueDetailModal.addAttachment')">
                  <input type="file" multiple class="dp-comment-attach-input" :disabled="readOnly" @change="onCommentFiles" />
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="17" height="17" v-html="actionIcon('plus')"></svg>
                </label>
                <button class="cmt-composer-send" :disabled="(!commentText.trim() && !commentFiles.length) || commentSubmitting || readOnly" :aria-label="t('views.issueDetailModal.commentPlaceholder')" @click="submitComment">
                  <BusySlot :state="busy.state('comment')" :size="13"><svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('send')"></svg></BusySlot>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Divider resizer — drag to change the right width; a click (without dragging) toggles collapse -->
        <div
          class="right-resizer"
          role="separator"
          :aria-label="t('views.issueDetailModal.resizePanel')"
          :title="t('views.issueDetailModal.resizePanel')"
          @mousedown.prevent="startRightResize"
        >
          <span class="right-resizer-grip">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon(rightCollapsed ? 'chevron-left' : 'chevron-right')"></svg>
          </span>
        </div>

        <!-- Right: Info + History -->
        <div class="modal-right" :style="{ width: rightWidth + 'px' }">
          <div class="modal-right-info">
            <!-- CRM ticket info goes at the top of the info section, not below the body. -->
            <CrmInfoSection v-if="isCrmIssue" :issue="currentIssue" class="modal-right-crm" />
            <IssueInfoProps :issue="currentIssue" @filter-tag="(tag) => $emit('filterTag', tag)" />
            <IssueDevStatus :code="currentIssue.code" />
          </div>
          <div class="history-header history-header-row">
            <span>{{ t('views.issueDetailModal.history') }}</span>
            <button
              v-if="!props.readOnly"
              type="button"
              class="version-history-btn"
              :title="t('views.issueDetailModal.versionHistoryTitle')"
              @click="showHistoryDialog = true"
            ><svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('history')"></svg></button>
          </div>
          <div class="history-list">
            <div v-if="!sortedActivities.length" class="ui-empty history-empty">{{ t('views.issueDetailModal.noHistory') }}</div>
            <div v-for="act in sortedActivities" :key="act.id" class="history-item">
              <div class="history-icon" :class="act.type">
                <svg v-if="act.type === 'created'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('plus')"></svg>
                <svg v-else-if="act.type === 'status_changed'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('history')"></svg>
                <svg v-else-if="act.type === 'assigned'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="notificationIcon('assigned')"></svg>
                <svg v-else-if="act.type === 'release_linked'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('link')"></svg>
                <svg v-else-if="act.type.startsWith('agent_')" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('sparkles')"></svg>
                <svg v-else-if="act.type === 'issue_linked' || act.type === 'issue_unlinked'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('link')"></svg>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('edit')"></svg>
              </div>
              <div class="history-content">
                <div class="history-top">
                  <span class="history-desc history-desc-top">{{ renderActivity(act) }}<ActivityAgentRefs :act="act" /></span>
                  <span class="history-time history-time-click" :title="act.timestamp" role="button" @click="toggleTime(act.id)">{{ expandedTimes.has(act.id) ? fullTime(act.timestamp) : formatRelative(act.timestamp) }}</span>
                </div>
                <div v-if="act.user" class="history-actor"><UserAvatar :id="actorId(act)" :name="act.user" :color="getCommentColor(actorId(act))" :fallback-letter="(act.user || '?').charAt(0)" :size="18" class="history-actor-ava" @click="goToUser(act.userId, act.user)" /><span class="history-user history-user-link" @click="goToUser(act.userId, act.user)">{{ act.user }}</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <ImageLightbox :src="lightboxSrc" :fileName="lightboxName" :contentType="lightboxType" @close="closeLightbox" />
  <IssueHistoryDialog v-if="showHistoryDialog" :project-id="currentIssue.projectId" :issue-id="currentIssue.id" :readonly="!canEdit" @close="showHistoryDialog = false" />
  <IssueExportModal v-if="exportOpen" :issue="currentIssue" @close="exportOpen = false" />
</template>

<script setup lang="ts">
import { ref, reactive, computed, nextTick, inject, onMounted, onUnmounted, watch, defineAsyncComponent } from 'vue'
import type { Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import { useAgentTargetStore } from '@/stores/agentTargetStore'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import type { Issue } from '@/types/issue'
import { typeLabelMap, typeHexMap, typeIcon } from '@/utils/issue'
import { renderActivity } from '@/utils/activityLabel'
import ActivityAgentRefs from '@/components/ActivityAgentRefs.vue'
import { actionIcon, notificationIcon } from '@/utils/uiIcons'
import { raiseOnPress } from '@/utils/modalStack'
import { useDialogWindow } from '@/composables/useDialogWindow'
import { marked } from 'marked'
import { highlightMentions, joinSplitTableRows } from '@/utils/jiraMarkup'
import IssueDetailContent from '@/components/IssueDetailContent.vue'
import AgentActions from '@/components/AgentActions.vue'
import IssueAgentActions from '@/components/IssueAgentActions.vue'
import IssueDevStatus from '@/components/IssueDevStatus.vue'
import { useDialog } from '@/stores/dialogStore'
import { useIssuePermission } from '@/composables/useIssuePermission'

const dialog = useDialog()
const exportOpen = ref(false)
import IssueInfoProps from '@/components/IssueInfoProps.vue'
import CrmInfoSection from '@/components/CrmInfoSection.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import BusySlot from '@/components/BusySlot.vue'
import { useBusy } from '@/composables/useBusy'
import MentionDropdown from '@/components/MentionDropdown.vue'
import { formatDate } from '@/i18n/format'

const IssueRegisterModal = defineAsyncComponent(() => import('@/components/IssueRegisterModal.vue'))
const CrmTicketFormModal = defineAsyncComponent(() => import('@/components/CrmTicketFormModal.vue'))
const IssueHistoryDialog = defineAsyncComponent(() => import('@/components/IssueHistoryDialog.vue'))
const IssueExportModal = defineAsyncComponent(() => import('@/components/IssueExportModal.vue'))

const props = withDefaults(defineProps<{ issue: Issue; readOnly?: boolean; pageMode?: boolean; startInEdit?: boolean }>(), { readOnly: false, pageMode: false, startInEdit: false })
// Anonymous (public) read-only — hides the edit/delete/comment/agent actions and routes code
// lookups to the public endpoint.
const readOnly = computed(() => props.readOnly === true)
const { canEditIssue, canDeleteIssue } = useIssuePermission()
const emit = defineEmits<{ close: []; filterTag: [tag: string]; switchIssue: [issue: Issue]; delete: [issue: Issue]; backToList: []; exitEdit: []; refresh: [] }>()
// IST-99: header delete and comment send show their spinner/check in the icon slot (BusySlot).
const busy = useBusy()
const onDelete = async () => {
  if (!currentIssue.value) return
  const issue = currentIssue.value
  // sub-issue count — clearly displayed to the user
  const subCount = issueStore.getSubIssueCount(issue.id)
  const msg = subCount > 0
    ? t('views.issueListView.delete.withSubs', { code: issue.code, title: issue.title, n: subCount })
    : t('views.issueListView.delete.single', { code: issue.code, title: issue.title })
  if (!(await dialog.confirm({ message: msg, danger: true }))) return
  try {
    await busy.run('delete', () => issueStore.deleteIssue(issue.id, issue.projectId))
  } finally {
    emit('delete', issue) // parent can clean up list cache / handle other follow-up
    emit('close')
  }
}

const { t } = useI18n()
const issueStore = useIssueStore()
const orgStore = useOrgStore()
const router = useRouter()
const issueViewStore = useIssueViewStore()
// Switch the same issue between the popup and the dedicated page. A one-off switch — it doesn't
// touch the saved view-mode preference, so 'auto' keeps deciding for the next issue you open.
const toggleViewMode = () => {
  const code = currentIssue.value?.code
  if (!code) return
  if (props.pageMode) {
    // Return to the list we came from (filters intact) and let it reopen this issue as a popup.
    const ret = issueViewStore.listReturn
    router.push(ret
      ? { path: ret.path, query: { ...ret.query, code, modal: '1' } }
      : { name: 'issues', query: { code, modal: '1' } })
  } else {
    // No close emit — the navigation unmounts the host view along with this popup, and closing
    // first would let the list's URL sync overwrite the push.
    router.push({ name: 'issue-detail', params: { code } })
  }
}
const goToProfile = (id: string) => {
  if (!id) return
  emit('close')
  router.push({ name: 'profile', params: { id } })
}
const authStore = useAuthStore()
const openUserProfile = inject<(name: string) => void>('openUserProfile', () => {})
// Navigate to a user from an activity entry or comment — userId first (no name matching needed),
// falling back to resolving an id from the name.
// Push a path (/profile/:id) — named routes require orgSlug, so a path is safer (the router fixes
// up the slug).
const goToUser = (userId?: string | null, name?: string | null) => {
  let id = userId || null
  if (!id && name) id = issueStore.assignees.find(a => a.name === name)?.id || null
  if (!id) return
  // Don't emit close — the parent's modalIssue watcher would run syncFiltersToUrl, send us back to
  // /issues and undo the profile navigation. The modal unmounts on its own once the route changes.
  router.push(`/profile/${id}`)
}

// ── Right (info/activity) panel resize · collapse ──
// Same mechanism as the issue list's side panel (.panel-resizer): dragging the divider changes the
// width, clicking it without moving toggles collapse. Width and collapsed state persist in
// localStorage.
const RIGHT_WIDTH_KEY = 'issue-detail-right-width'
const RIGHT_COLLAPSED_KEY = 'issue-detail-right-collapsed'
const MIN_RIGHT_WIDTH = 240
const MIN_LEFT_WIDTH = 420
const splitRef = ref<HTMLElement | null>(null)
const rightWidth = ref(Number(localStorage.getItem(RIGHT_WIDTH_KEY)) || 300)
const rightCollapsed = ref(localStorage.getItem(RIGHT_COLLAPSED_KEY) === '1')
let _rsStartX = 0
let _rsStartW = 0
let _rsMoved = false

function setRightCollapsed(v: boolean) {
  rightCollapsed.value = v
  localStorage.setItem(RIGHT_COLLAPSED_KEY, v ? '1' : '0')
}
function maxRightWidth() {
  const w = splitRef.value?.clientWidth || 0
  return Math.max(MIN_RIGHT_WIDTH, w - MIN_LEFT_WIDTH)
}
function startRightResize(e: MouseEvent) {
  _rsStartX = e.clientX
  _rsStartW = rightWidth.value
  _rsMoved = false
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onRightResizeMove)
  document.addEventListener('mouseup', onRightResizeUp)
}
function onRightResizeMove(e: MouseEvent) {
  if (!_rsMoved && Math.abs(e.clientX - _rsStartX) <= 3) return
  _rsMoved = true
  // Dragging from a collapsed state expands it and tracks the drag width.
  if (rightCollapsed.value) setRightCollapsed(false)
  rightWidth.value = Math.min(maxRightWidth(), Math.max(MIN_RIGHT_WIDTH, _rsStartW + (_rsStartX - e.clientX)))
}
function onRightResizeUp() {
  document.body.style.userSelect = ''
  document.removeEventListener('mousemove', onRightResizeMove)
  document.removeEventListener('mouseup', onRightResizeUp)
  if (_rsMoved) localStorage.setItem(RIGHT_WIDTH_KEY, String(rightWidth.value))
  else setRightCollapsed(!rightCollapsed.value)
}
// Clamp so a stored width can't squeeze out the edit/body area when the window shrinks.
function clampRightWidth() {
  const maxW = maxRightWidth()
  if (rightWidth.value > maxW) rightWidth.value = maxW
}
onMounted(() => window.addEventListener('resize', clampRightWidth))
onUnmounted(() => {
  window.removeEventListener('resize', clampRightWidth)
  document.removeEventListener('mousemove', onRightResizeMove)
  document.removeEventListener('mouseup', onRightResizeUp)
})

const contentRef = ref<{ reload: () => Promise<void> } | null>(null)
const lightboxSrc = ref('')
const lightboxName = ref('')
const lightboxType = ref('')
const closeLightbox = () => { lightboxSrc.value = ''; lightboxName.value = ''; lightboxType.value = '' }
const refreshing = ref(false)
const refresh = async () => {
  if (refreshing.value) return
  refreshing.value = true
  try {
    // In page mode the view owns its own copy (fetched by code, never put in the store), so ask the
    // parent to re-fetch. Otherwise refresh the store record — currentIssue reads through to it, so
    // the body, comments and history all update together.
    const owned = !!issueStore.getIssueById(props.issue.id)
    if (!owned) emit('refresh')
    await Promise.all([
      owned ? issueStore.refreshSingleIssue(props.issue.id, props.issue.projectId) : Promise.resolve(),
      contentRef.value?.reload(),
    ])
  } catch (e) { console.error(e) }
  setTimeout(() => { refreshing.value = false }, 500)
}
const onContentFilterTag = (tag: string) => emit('filterTag', tag)
const onContentOpenParent = (p: Issue) => requestSwitch(p)
const onNavigateIssueByCode = async (code: string) => {
  try {
    const { get } = await import('@/api/client')
    const path = readOnly.value
      ? `/public/issues/${encodeURIComponent(code)}`
      : `/issues/${encodeURIComponent(code)}`
    const issue = await get<Issue>(path)
    if (issue) requestSwitch(issue)
  } catch { /* ignore */ }
}

// Arriving at page mode with ?edit=1 starts directly in edit mode (except when read-only)
const mode = ref<'view' | 'edit'>(props.startInEdit && !props.readOnly && canEditIssue(props.issue) ? 'edit' : 'view')
const editCode = ref(props.issue.code)
watch(mode, (v) => { if (v === 'edit') editCode.value = currentIssue.value.code })

const registerModalRef = ref<any>(null)

/**
 * 에이전트로 다듬기 in this header, driven by the inline form below (RLY-5-107).
 *
 * The capability is the target's, so it is read here rather than waited for from the child — the
 * button has to be right on the first frame of edit mode, and the form is an async component that
 * may not have mounted yet. `draftRunning` polls the child instead: it is the child's own state,
 * and a `setInterval` while a run is in flight is cheaper than another cross-component channel.
 */
const draftAvailable = computed(() => useAgentTargetStore().supports('runnerAsk') === 'direct')
const draftRunning = ref(false)
let draftPoll: number | undefined
watch(mode, (v) => {
  window.clearInterval(draftPoll)
  draftPoll = undefined
  draftRunning.value = false
  if (v !== 'edit') return
  draftPoll = window.setInterval(() => {
    draftRunning.value = registerModalRef.value?.draftRunningNow?.() === true
  }, 150)
})
onUnmounted(() => window.clearInterval(draftPoll))
// prompt user when there are unsaved changes in edit mode. also used externally (close/navigate/cancel).
// whether a comment is being written/edited — new comment input + attachments, or ongoing comment edit.
const hasUnsavedComment = () => {
  if (commentText.value.trim()) return true
  if (commentFiles.value.length) return true
  if (editingCommentId.value) return true
  return false
}
const confirmDiscardIfDirty = async (): Promise<boolean> => {
  const r = registerModalRef.value
  const editDirty = mode.value === 'edit' && (typeof r?.isDirtyNow === 'function' ? r.isDirtyNow() : !!r?.isDirty?.value)
  if (!editDirty && !hasUnsavedComment()) return true
  const msg = editDirty ? t('views.issueDetailModal.discardChanges') : t('views.issueDetailModal.discardComment')
  return dialog.confirm({
    message: msg,
    danger: true,
    confirmLabel: t('views.issueDetailModal.discardConfirm'),
    cancelLabel: t('views.issueDetailModal.discardCancel'),
  })
}
const exitEditMode = async () => {
  if (!(await confirmDiscardIfDirty())) return
  mode.value = 'view'
  emit('exitEdit')
}
// Cancel or save completion from the inline CRM intake form — the form runs its own confirmation,
// so all we do here is return to view mode.
const onEditHostClose = () => {
  mode.value = 'view'
  emit('exitEdit')
}
const requestClose = async () => {
  if (!(await confirmDiscardIfDirty())) return
  emit('close')
}
const requestSwitch = (issue: Issue) => {
  if (!confirmDiscardIfDirty()) return
  // Following a related issue is a jump sideways, not a step up — remember where it came from so the
  // header offers a way back. Page mode gets its entry from the router instead.
  issueHistory.value.push(currentIssue.value.id)
  if (!props.pageMode) history.pushState({ issueSwitch: true }, '')
  mode.value = 'view'
  emit('switchIssue', issue)
}

const prevIssueCode = computed(() => {
  const id = issueHistory.value[issueHistory.value.length - 1]
  // Coming down from the parent already has its own shortcut next to this one — two buttons with the
  // same code side by side is just noise.
  if (!id || id === currentIssue.value.parentId) return ''
  return issueStore.getIssueById(id)?.code || ''
})

const goBackIssue = () => {
  if (!confirmDiscardIfDirty()) return
  const prevId = issueHistory.value.pop()
  const prev = prevId ? issueStore.getIssueById(prevId) : null
  if (!prev) return
  mode.value = 'view'
  emit('switchIssue', prev)
}
const mobileTab = ref<'comments' | 'history'>('comments')

const currentIssue = computed(() => issueStore.getIssueById(props.issue.id) ?? props.issue)
// Edit/delete/revert need edit rights on top of not being in public mode (IST-72).
const canEdit = computed(() => !readOnly.value && canEditIssue(currentIssue.value))
const canDelete = computed(() => !readOnly.value && canDeleteIssue(currentIssue.value))
// For CRM tickets the edit host mounts the CRM intake form (ticket edit) instead of the regular
// issue form.
const isCrmIssue = computed(() => issueStore.getProjectById(currentIssue.value.projectId)?.template === 'crm')
const showHistoryDialog = ref(false)
const parentIssue = computed(() => currentIssue.value.parentId ? issueStore.getIssueById(currentIssue.value.parentId) : null)
// Per-project upload size limit (MB/bytes), defaulting to 3MB when unset. The server does the
// authoritative check; this is an up-front block for the sake of UX.
const maxFileMb = computed(() => {
  const mb = issueStore.projects.find(p => p.id === currentIssue.value?.projectId)?.maxFileSizeMb
  return mb && mb > 0 ? mb : 3
})
const maxFileBytes = computed(() => maxFileMb.value * 1024 * 1024)
// Older activities — comments especially — were recorded with the actor's name only, so the avatar
// had no id to resolve and fell back to a bare initial while other rows showed the real photo. Look
// the id up by name when it is missing.
const actorId = (act: { userId?: string | null; user?: string | null }) =>
  act.userId || issueStore.assignees.find((a) => a.name === act.user)?.id || ''

const agentCommentList = computed(() =>
  (currentIssue.value.comments || []).map((c: any) => ({ author: c.userName as string | undefined, body: (c.text || c.body || '') as string })),
)

const openParentIssue = () => {
  if (!parentIssue.value) return
  if (!confirmDiscardIfDirty()) return
  issueHistory.value.pop()
  mode.value = 'view'
  emit('switchIssue', parentIssue.value)
}

const issueHistory = ref<string[]>([])

const onOpenSubIssue = (sub: Issue) => {
  if (!confirmDiscardIfDirty()) return
  issueHistory.value.push(currentIssue.value.id)
  // In page mode a sub-issue switch goes through router.push(IssueDetailView), so don't fabricate a
  // history entry.
  if (!props.pageMode) history.pushState({ subIssue: true }, '')
  mode.value = 'view'
  emit('switchIssue', sub)
}

const onPopState = () => {
  // back navigation is an intentional user action, so always check dirty state.
  if (!confirmDiscardIfDirty()) return
  const prevId = issueHistory.value.pop()
  if (prevId) {
    const prevIssue = issueStore.getIssueById(prevId)
    if (prevIssue) {
      mode.value = 'view'
      emit('switchIssue', prevIssue)
      return
    }
  }
  emit('close')
}

// A floating window like the conversations — stack, window bar, expand, resize grip (IST-57,
// IST-119). As a page it keeps only its stack slot. Expand is not remembered — each popup opens as a
// window.
const windowEl = ref<HTMLElement | null>(null)
const { modalStackId, overlayZ, isTop, raise, expanded, toggleExpand, overlayClass, boxClass, dragEnabled, onBackdrop } = useDialogWindow({
  el: windowEl,
  prefix: 'issue',
  kind: 'issue',
  label: () => currentIssue.value?.code || '',
  close: () => void requestClose(),
  placementKey: 'it-issue-dialog-box',
  windowed: !props.pageMode,
})
// For App's global issue modal, which is brought forward from outside.
defineExpose({ raise })
const onKeydown = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return
  if (!isTop()) return
  e.stopPropagation()
  if (mode.value === 'edit') {
    const r = registerModalRef.value
    const hasMenu = typeof r?.hasOpenMenuNow === 'function' ? r.hasOpenMenuNow() : !!r?.hasOpenMenu?.value
    if (hasMenu) {
      r?.closeAllMenus?.()
      return
    }
    exitEditMode()
    return
  }
  // Even in view mode, confirm before closing if something is unsaved (a comment in progress, …).
  void requestClose()
}

// Phone layout. Matches the 768px CSS breakpoint, so the markup and the styles agree on what
// "mobile" means.
const isMobile = ref(typeof window !== 'undefined' && window.innerWidth <= 768)
const onViewportResize = () => { isMobile.value = window.innerWidth <= 768 }

// Overflow menu for the actions that no longer fit the phone header.
const moreOpen = ref(false)
const closeMore = () => { moreOpen.value = false }
watch(isMobile, (m) => { if (!m) moreOpen.value = false })

onMounted(() => {
  window.addEventListener('resize', onViewportResize)
  document.addEventListener('click', closeMore)
  // In page mode vue-router handles browser back itself. Intercepting popstate would stack the real
  // history.back on top of onPopState's emit('close') → router.back and jump back two entries.
  if (!props.pageMode) window.addEventListener('popstate', onPopState)
  window.addEventListener('keydown', onKeydown)
})

// Load the full data on first open and on a sub-issue switch (props.issue.id change).
// This keeps the body and comments visible in contexts where the getIssueById cache holds no full
// record (release management, for instance).
watch(() => props.issue.id, async () => {
  await issueStore.refreshSingleIssue(props.issue.id, props.issue.projectId).catch(() => {})
  // Opening a sub-issue directly (by URL) leaves the parent out of the cache, so the parent
  // breadcrumb and buttons don't render → load the parent too.
  const cur = issueStore.getIssueById(props.issue.id)
  if (cur?.parentId && !issueStore.getIssueById(cur.parentId)) {
    issueStore.refreshSingleIssue(cur.parentId, cur.projectId).catch(() => {})
  }
}, { immediate: true })
onUnmounted(() => {
  window.removeEventListener('resize', onViewportResize)
  document.removeEventListener('click', closeMore)
  window.removeEventListener('popstate', onPopState)
  window.removeEventListener('keydown', onKeydown)
})

const codeCopied = ref(false)
const copyCode = () => {
  navigator.clipboard.writeText(currentIssue.value.code).then(() => {
    codeCopied.value = true
    setTimeout(() => { codeCopied.value = false }, 2000)
  })
}
const linkCopied = ref(false)
const copyIssueLink = () => {
  const slug = orgStore.activeSlug
  const url = slug
    ? `${window.location.origin}/${slug}/issue/${currentIssue.value.code}`
    : `${window.location.origin}/issue/${currentIssue.value.code}`
  navigator.clipboard.writeText(url).then(() => {
    linkCopied.value = true
    setTimeout(() => { linkCopied.value = false }, 2000)
  })
}
const commentText = ref('')
const commentSubmitting = computed(() => busy.is('comment'))
const commentTextarea = ref<HTMLTextAreaElement | null>(null)
const commentFiles = ref<File[]>([])
const commentAgentVisible = ref(true)
// Shared size/count check for the picker and drag-and-drop.
const addCommentFiles = (list: Ref<File[]>, files: File[], extraCount = 0) => {
  if (!files.length) return
  if (files.some(f => f.size > maxFileBytes.value)) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooLarge', { mb: maxFileMb.value }) }); return }
  if (list.value.length + extraCount + files.length > 10) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooMany') }); return }
  list.value.push(...files)
}
const onCommentFiles = (e: Event) => {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  addCommentFiles(commentFiles, files)
}
const onCommentDrop = (files: File[]) => addCommentFiles(commentFiles, files)
const removeCommentFile = (i: number) => { commentFiles.value.splice(i, 1) }
const handleCommentImagePaste = (event: ClipboardEvent, list: Ref<File[]>, extraCount = 0) => {
  const items = event.clipboardData?.items
  if (!items) return
  const images: File[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const f = it.getAsFile()
      if (!f) continue
      const ext = (f.type.split('/')[1] || 'png').split(';')[0] || 'png'
      const hasUsefulName = f.name && f.name !== 'image.png' && !/^image\.\w+$/i.test(f.name)
      const named = hasUsefulName ? f : new File([f], `pasted-${Date.now()}-${i}.${ext}`, { type: f.type })
      images.push(named)
    }
  }
  if (!images.length) return
  event.preventDefault()
  if (images.some(f => f.size > maxFileBytes.value)) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooLarge', { mb: maxFileMb.value }) }); return }
  if (list.value.length + extraCount + images.length > 10) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooMany') }); return }
  list.value.push(...images)
}
const onCommentPaste = (e: ClipboardEvent) => handleCommentImagePaste(e, commentFiles)
const autoResizeCommentTextarea = () => {
  const el = commentTextarea.value
  if (!el) return
  el.style.height = 'auto'
  // expand to fit content up to 7 lines. measure line-height to cap precisely at 7 rows.
  const cs = getComputedStyle(el)
  const lineH = parseFloat(cs.lineHeight) || 20
  const padT = parseFloat(cs.paddingTop) || 0
  const padB = parseFloat(cs.paddingBottom) || 0
  const cap = Math.ceil(lineH * 7 + padT + padB)
  el.style.height = Math.min(el.scrollHeight, cap) + 'px'
}
const onCommentTextareaInput = () => {
  onCommentInput()
  autoResizeCommentTextarea()
}
watch(commentText, () => nextTick(autoResizeCommentTextarea))
const removeCommentAttachment = async (c: any, attachmentId: string) => {
  if (!(await dialog.confirm({ message: t('views.issueDetailModal.deleteAttachmentConfirm'), danger: true }))) return
  const next = ((c.attachments || []) as any[]).filter(a => a.id !== attachmentId)
  try {
    await issueStore.updateComment(currentIssue.value.id, c.id, c.content || '', next)
    delete commentThumbs.value[attachmentId]
  } catch (e) { console.error('Failed to remove attachment:', e) }
}
const openCommentAttachment = async (commentId: string, att: any) => {
  try {
    const url = await issueStore.getCommentAttachmentUrl(currentIssue.value.id, commentId, att.id)
    lightboxSrc.value = url
    lightboxName.value = att.fileName || ''
    lightboxType.value = att.contentType || ''
  } catch { /* ignore */ }
}
const isImageAttachment = (att: any) => att?.contentType && String(att.contentType).startsWith('image/')
const commentThumbs = ref<Record<string, string>>({})
const loadCommentThumbs = async () => {
  for (const c of (currentIssue.value.comments || [])) {
    for (const att of ((c as any).attachments || [])) {
      if (isImageAttachment(att) && !commentThumbs.value[att.id]) {
        try { commentThumbs.value[att.id] = await issueStore.getCommentAttachmentUrl(currentIssue.value.id, c.id, att.id) } catch { /* ignore */ }
      }
    }
  }
}
watch(() => currentIssue.value.id, () => {
  commentThumbs.value = {}
  loadCommentThumbs()
}, { immediate: true })
watch(() => currentIssue.value.comments?.length, loadCommentThumbs)

// ── mention autocomplete ──
const mentionOpen = ref(false)
const mentionQuery = ref('')
const mentionIdx = ref(0)
const mentionStart = ref(0) // position of the @ character
const mentionPos = ref({ top: 0, left: 0 })

const mentionPool = computed(() => {
  const pid = currentIssue.value?.projectId
  return pid ? issueStore.getAssigneesForProject(pid) : issueStore.assignees.filter(a => a.active !== false)
})
const mentionFiltered = computed(() => {
  const q = mentionQuery.value.toLowerCase()
  return mentionPool.value.filter(a => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)).slice(0, 8)
})

const onCommentInput = () => {
  const el = commentTextarea.value
  if (!el) return
  const pos = el.selectionStart
  const text = commentText.value.slice(0, pos)
  // find the part after @ with no spaces
  const match = text.match(/@([^\s]*)$/)
  if (match) {
    mentionOpen.value = true
    mentionQuery.value = match[1]!
    mentionStart.value = pos - match[0].length
    mentionIdx.value = 0
    // calculate position: display below the textarea
    mentionPos.value = { top: el.offsetHeight + 4, left: 0 }
  } else {
    mentionOpen.value = false
  }
}

const selectMention = (assignee: { name: string }) => {
  const before = commentText.value.slice(0, mentionStart.value)
  const after = commentText.value.slice(commentTextarea.value?.selectionStart ?? mentionStart.value)
  commentText.value = `${before}@${assignee.name} ${after}`
  mentionOpen.value = false
  nextTick(() => {
    const cursor = mentionStart.value + assignee.name.length + 2 // @name + space
    commentTextarea.value?.setSelectionRange(cursor, cursor)
    commentTextarea.value?.focus()
    autoResizeCommentTextarea()
  })
}

const onCommentKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !mentionOpen.value) {
    e.preventDefault()
    if (commentText.value.trim()) submitComment()
    return
  }
  if (!mentionOpen.value) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    mentionIdx.value = Math.min(mentionIdx.value + 1, mentionFiltered.value.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    mentionIdx.value = Math.max(mentionIdx.value - 1, 0)
  } else if (e.key === 'Enter' && mentionFiltered.value.length) {
    e.preventDefault()
    selectMention(mentionFiltered.value[mentionIdx.value]!)
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    mentionOpen.value = false
  }
}

const sortedComments = computed(() =>
  [...(currentIssue.value.comments || [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
)

const getCommentColor = (userId: string) => issueStore.getAssigneeColor(userId)

const renderMention = (text: string) => {
  const names = issueStore.assignees
  // 1) markdown → HTML. breaks:true turns a single \n into <br> as well.
  // Comments are usually typed chat-style, with line breaks and no markdown, so standard GFM (where
  // only \n\n separates paragraphs) would swallow single breaks and run everything onto one line.
  // Preserve every line break, as chat/comment UIs conventionally do.
  let html: string
  try {
    html = marked.parse(joinSplitTableRows(text || ''), { async: false, gfm: true, breaks: true }) as string
  } catch {
    html = (text || '').replace(/\n/g, '<br>')
  }
  // 2) add target=_blank to external links generated by marked + attach comment-specific class.
  html = html.replace(/<a\s+href="(https?:\/\/[^"]+)"/g, '<a class="cmt-link" target="_blank" rel="noopener" href="$1"')
  // 3) replace @username mentions — shares the body's utility (only registered names get tagged).
  return highlightMentions(html, names)
}

const onMentionClick = (e: MouseEvent) => {
  const target = e.target as HTMLElement
  // A click on the avatar child also resolves up to .mention-tag
  const name = (target.closest('.mention-tag') as HTMLElement | null)?.dataset?.mention
  if (name) openUserProfile(name)
}

const submitComment = async () => {
  if (!commentText.value.trim() && !commentFiles.value.length) return
  await busy.run('comment', async () => {
    const sent = await issueStore.addComment(currentIssue.value.id, commentText.value.trim(), commentFiles.value, { agentVisible: commentAgentVisible.value })
    if (!sent) return false
    commentText.value = ''
    commentFiles.value = []
    nextTick(autoResizeCommentTextarea)
    return true
  }).catch((e) => console.error('Failed to add comment:', e))
}

const isMyComment = (userId: string) => authStore.currentUser?.userId === userId

const editingCommentId = ref<string | null>(null)
const editingCommentText = ref('')
// edit textarea rows — dynamically determined between 1..7 based on content line count (fixed rows 2 removed).
const editCommentRows = computed(() => {
  const lines = (editingCommentText.value || '').split('\n').length
  return Math.min(7, Math.max(1, lines))
})
const editingCommentAttachments = ref<any[]>([])
const editingCommentNewFiles = ref<File[]>([])
const editCommentTextarea = ref<HTMLTextAreaElement | null>(null)
const onEditCommentPaste = (e: ClipboardEvent) => handleCommentImagePaste(e, editingCommentNewFiles, editingCommentAttachments.value.length)
const onEditCommentDrop = (files: File[]) => addCommentFiles(editingCommentNewFiles, files, editingCommentAttachments.value.length)
const removeEditingNewFile = (i: number) => { editingCommentNewFiles.value.splice(i, 1) }
const autoResizeEditTextarea = () => {
  const el = editCommentTextarea.value
  if (!el) return
  el.style.height = 'auto'
  // expand input height based on content length when editing long comments (up to 65% of viewport).
  const cap = Math.max(280, Math.floor(window.innerHeight * 0.65))
  el.style.height = Math.min(el.scrollHeight, cap) + 'px'
}
const removeEditingAttachment = (attachmentId: string) => {
  editingCommentAttachments.value = editingCommentAttachments.value.filter(a => a.id !== attachmentId)
}

const startEditComment = (c: any) => {
  editingCommentId.value = c.id
  editingCommentText.value = c.content
  editingCommentAttachments.value = [...((c.attachments || []) as any[])]
  editingCommentNewFiles.value = []
  nextTick(autoResizeEditTextarea)
}
const cancelEditComment = () => {
  editingCommentId.value = null
  editingCommentText.value = ''
  editingCommentAttachments.value = []
  editingCommentNewFiles.value = []
}

const editCommentSaving = ref(false)
const saveEditComment = async (commentId: string) => {
  if (!editingCommentText.value.trim() && !editingCommentAttachments.value.length && !editingCommentNewFiles.value.length) return
  if (editCommentSaving.value) return
  editCommentSaving.value = true
  try {
    let merged = editingCommentAttachments.value
    if (editingCommentNewFiles.value.length) {
      const uploaded = await issueStore.uploadCommentAttachments(currentIssue.value.id, commentId, editingCommentNewFiles.value)
      merged = [...merged, ...uploaded]
    }
    await issueStore.updateComment(currentIssue.value.id, commentId, editingCommentText.value.trim(), merged)
    editingCommentId.value = null
    editingCommentText.value = ''
    editingCommentAttachments.value = []
    editingCommentNewFiles.value = []
  } catch (e) { console.error('Failed to update comment:', e) }
  finally { editCommentSaving.value = false }
}

const removeCommentBusy = ref<string | null>(null)
const removeComment = async (commentId: string) => {
  if (!(await dialog.confirm({ message: t('views.issueDetailModal.deleteCommentConfirm'), danger: true }))) return
  if (removeCommentBusy.value) return
  removeCommentBusy.value = commentId
  try { await issueStore.deleteComment(currentIssue.value.id, commentId) }
  catch (e) { console.error('Failed to delete comment:', e) }
  finally { removeCommentBusy.value = null }
}

const sortedActivities = computed(() =>
  [...(currentIssue.value.activities || [])].sort((a, b) => b.timestamp.localeCompare(a.timestamp))
)

const onSave = async (_payload: any, _id?: string) => {
  if (editCode.value && editCode.value !== currentIssue.value.code) {
    await issueStore.updateIssue(currentIssue.value.id, { code: editCode.value } as any)
  }
  mode.value = 'view'
  emit('exitEdit')
}

const formatRelative = (ts: string) => {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000)
  if (diff < 60) return t('time.justNow')
  if (diff < 3600) return t('time.minutesAgo', { n: Math.floor(diff / 60) })
  if (diff < 86400) return t('time.hoursAgo', { n: Math.floor(diff / 3600) })
  if (diff < 604800) return t('time.daysAgo', { n: Math.floor(diff / 86400) })
  return formatDate(ts, { year: 'numeric', month: 'short', day: 'numeric' })
}
// Clicking an activity entry's time toggles it to the absolute timestamp.
const expandedTimes = ref<Set<string>>(new Set())
const toggleTime = (id: string) => {
  const s = new Set(expandedTimes.value)
  s.has(id) ? s.delete(id) : s.add(id)
  expandedTimes.value = s
}
const fullTime = (ts: string) => formatDate(ts, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
</script>

<style scoped lang="scss">
.history-header-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.version-history-btn {
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  padding: 4px; border-radius: var(--radius-sm, 6px);
  border: none; color: var(--primary-600); background: transparent;
}
.version-history-btn:hover { background: var(--primary-50); }
.history-time-click { cursor: pointer; }
.history-time-click:hover { text-decoration: underline; opacity: 0.85; }
/* Activity log: description and time on top, the user below (consistent with the activity logs on
   other screens) */
.history-top .history-desc-top { flex: 1; min-width: 0; }
.history-actor { margin-top: 2px; display: inline-flex; align-items: center; gap: 4px; }
.history-actor-ava { cursor: pointer; }

.modal-content {
  width: 100%;
  max-width: 1200px;
  height: 92vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* As a popup, frame, resize grip and expanded size are the shared `.win-box` (main.scss). */
}

/* Page mode (IssueDetailView): drop the overlay, background and shadow and fill the area inside the
   app shell. The inner split keeps its own scrolling structure unchanged. */
.modal-overlay.page-mode {
  position: static;
  inset: auto;
  z-index: auto;
  padding: 0;
  background: none;
  align-items: stretch;
  height: 100%;
}
.modal-overlay.page-mode .modal-content {
  max-width: none;
  height: 100%;
  border: none;
  border-radius: 0;
  box-shadow: none;
  background: none;
}

/* In the issue-edit "popup" (non page-mode) the edit form's bottom action bar (.modal-footer) uses a
   different sticky bottom offset. The default (-space-3) cancels out .modal-body's bottom padding so
   it sits flush; in the popup we leave it at bottom:0 so the padding remains as breathing room.
   (The create page and side panel are unaffected.) */
.modal-overlay:not(.page-mode) :deep(.inline-form .modal-footer) {
  bottom: calc(var(--space-3) * -1) !important;
}

.modal-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  flex-shrink: 0;
  row-gap: var(--space-2);
  padding: var(--space-3) var(--space-3);
  border-bottom: 1px solid var(--neutral-50);
  /* The anchor for the centred 에이전트로 다듬기 (RLY-5-108). */
  position: relative;
}

/* Centred in the header, like the register form's (RLY-5-108). A narrow screen has no middle to
   spare, so there it joins the row before the right-hand buttons. */
/* Centred in flow, not absolutely: the left and right groups grow equally from zero, so the middle
   item sits at the centre when there is room and slides aside when the right group is wider —
   an absolute centre drew over the right-hand buttons in a narrow modal. */
.dm-agent-draft-btn,
.dm-agent-center {
  flex-shrink: 0;
  margin-inline: var(--space-2);
}
@media (max-width: 640px) {
  .dm-agent-draft-btn,
  .dm-agent-center { margin-left: auto; }
}
/* RLY-5-111 — the header button says it is working, not just that it is disabled. */
.dm-agent-spin { animation: dm-agent-spin 0.9s linear infinite; transform-origin: 50% 50%; }
@keyframes dm-agent-spin { to { transform: rotate(360deg); } }

.modal-header-left {
  flex: 1 1 0;
  min-width: min-content;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

/* Same for the agent ghost buttons (채팅 열기 …): clear, they take the filled title bar's colour. */
.modal-header :deep(.btn-ghost:not(:hover:enabled)) {
  background: var(--neutral-0);
}

/* The agent buttons come in at 30px and the server-agent ones at btn-sm's 28 — pin both to the
   row height so the header reads as one strip. */
.dm-agent-center :deep(.aa-btn),
.modal-header-right :deep(.aa-btn),
.modal-header-right :deep(.btn) {
  height: 28px;
}

.modal-header-right {
  flex: 1 1 0;
  /* Grows from zero but never narrower than its buttons — min-content would break the Korean
     labels one syllable per line. When the row runs out, the header wraps instead. */
  min-width: max-content;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-left: auto;
}

.back-to-list-btn {
  flex-shrink: 0;
  height: 28px;
  width: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 2px;
  color: var(--neutral-500);
  background: none;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all .1s;
}
.back-to-list-btn:hover {
  color: var(--primary-500);
  background: var(--primary-50);
}

.back-to-parent {
  &-btn {
    height: 24px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 6px;
    color: var(--neutral-500);
    background: none;
    border: none;
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: all .1s;

    &:hover {
      color: var(--primary-500);
      background: var(--primary-50);
    }
  }

  &-code {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-weight: 500;
  }
}

.issue-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-500);

  &-copy {
    position: relative;
    cursor: pointer;
    transition: color .1s;

    &:hover {
      color: var(--primary-500);
    }
  }
}
.copy-tip {
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translate(-50%, 4px);
  padding: 3px 8px;
  font-family: var(--font-sans);
  font-size: var(--text-xxs);
  font-weight: 500;
  color: var(--neutral-0);
  white-space: nowrap;
  pointer-events: none;
  background: var(--neutral-900);
  border-radius: var(--radius-sm);
  z-index: 100;
}
.issue-code-edit {
  width: 80px;
  padding: 2px 6px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-500);
  background: none;
  border: 1px dashed transparent;
  border-radius: var(--radius-sm);
  outline: none;
  transition: all .15s;

  &:hover {
    border-color: var(--neutral-300);
  }

  &:focus {
    color: var(--neutral-800);
    background: var(--neutral-0);
    border-color: var(--primary-400);
    border-style: solid;
    box-shadow: 0 0 0 2px var(--primary-50);
  }
}

.view-only-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
  cursor: help;
}

.header-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  /* 28px is the house header/btn-sm height (.it-shell .header-btn, .refresh-btn, .btn-sm). Padding
     alone left these a few pixels short of the icon buttons beside them. */
  height: 28px;
  box-sizing: border-box;
  padding: 0 10px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-600);
  /* The surface colour, not clear: as a floating window the title bar is filled (IST-57). */
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  transition: all .1s;

  &:hover {
    background: var(--neutral-50);
    border-color: var(--neutral-300);
  }

  &-danger {
    color: var(--danger-base);
    border-color: color-mix(in srgb, var(--danger-base) 50%, transparent);

    &:hover {
      color: var(--danger-dark);
      background: var(--danger-light);
      border-color: var(--danger-base);
    }
  }

  &-primary {
    color: var(--primary-600);
    background: var(--primary-50);
    border-color: var(--primary-100);

    &:hover {
      color: var(--primary-700);
      background: var(--primary-100);
      border-color: var(--primary-300);
    }
  }
}

/* ── Split Layout ── */
.modal-split {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  /* Container so the right-panel hide decision is made against the split width (edit area + right).
     The split width doesn't change when the right side is hidden, which makes it a stable basis. */
  container-type: inline-size;
}

.modal-left {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  > .modal-body {
    flex: 1;
    overflow-y: auto;
  }
}

/* The left/right divider doubles as the resizer. Drag to change the right width, click to toggle
   collapse (the tall grip button). Its layout width is 0 — both the hit area and the grip are
   overlaid on the divider (.modal-right's border-left) so they consume no horizontal space from the
   body or info areas. */
.right-resizer {
  position: relative;
  width: 0;
  flex-shrink: 0;
  align-self: stretch;
  z-index: 2;

  /* col-resize hit area laid over the divider */
  &::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: -5px;
    width: 10px;
    cursor: col-resize;
  }

  &:hover + .modal-right {
    border-left-color: var(--primary-300);
  }
}

.right-resizer-grip {
  position: absolute;
  top: 50%;
  left: 0;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 56px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  color: var(--neutral-400);
  box-shadow: var(--shadow-xs);
  cursor: col-resize;
  transition: height 0.15s, background 0.15s, border-color 0.15s, color 0.15s;
}

.right-resizer:hover .right-resizer-grip {
  height: 76px;
  border-color: var(--primary-300);
  background: var(--primary-50);
  color: var(--primary-600);
}

.modal-right {
  /* The width comes from an inline style (rightWidth) — this value is the initial/fallback one */
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-left: 1px solid var(--neutral-100);
  background: var(--neutral-25);
  transition: border-color 0.15s;
}

/* Collapsed: the right panel is gone. The resizer becomes the shell's right edge, so pull the grip
   inward to keep it from being clipped. */
.modal-split.right-collapsed .modal-right {
  display: none;
}

.modal-split.right-collapsed .right-resizer {
  &::before {
    left: -10px;
  }

  .right-resizer-grip {
    transform: translate(-100%, -50%);
  }
}

.modal-right-info {
  flex-shrink: 0;
  padding: var(--space-4) var(--space-3) var(--space-3);
  border-bottom: 1px solid var(--neutral-100);
  max-height: 70%;
  overflow-y: auto;
  background: var(--neutral-0);
}

.modal-right-crm {
  margin-bottom: var(--space-3);
}

/* hide left panel inline info on wide screens (shown in right panel) */
.modal-left :deep(.ic-info-inline) {
  display: none;
}

.modal-body {
  /* No top padding: the sticky .ic-title provides the top spacing itself, so it can
     pin flush to the container top with no gap for content to peek through. */
  padding: var(--space-4) var(--space-4) var(--space-3);
}

/* The inline CRM intake form creates no scroll container of its own and defers to the edit host's
   (.modal-body). A nested scroll container would push the save button off screen. */
.modal-body :deep(.ctf-overlay.ctf-inline),
.modal-body :deep(.ctf-overlay.ctf-inline .ctf-content) {
  height: auto;
}

/* ── Detail ── */
.detail-title {
  margin: 0 0 var(--space-3) 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 700;
  line-height: 1.3;
  color: var(--neutral-950);
}

.props {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: var(--space-2) var(--space-3);
  background: var(--neutral-25, var(--neutral-50));
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
}

.prop {
  &-row {
    display: flex;
    align-items: center;
    min-height: 36px;
    padding: 6px 0;
  }

  &-label {
    width: 80px;
    flex-shrink: 0;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--neutral-500);
  }

  &-val {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-sm);
    color: var(--neutral-800);
  }
}

.status {
  &-change-wrap {
    position: relative;
    // explicitly set z-index on the wrap so the dropdown stays on top even when
    // sibling panels inside the modal (e.g. activity history) form a new stacking context.
    z-index: 50;
  }

  &-change-btn {
    font: inherit;
    border: none;
    cursor: pointer;
    transition: filter .1s;

    &:hover {
      filter: brightness(.92);
    }
  }

  &-dropdown {
    position: absolute;
    top: 100%;
    left: 0;
    min-width: 140px;
    margin-top: 4px;
    padding: 3px;
    background: var(--neutral-0);
    border: 1px solid var(--neutral-100);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-xl);
    // elevate to the same level as IssueRegisterModal's .dropdown (9999).
    z-index: 9999;
  }

  &-drop-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    font: inherit;
    font-size: var(--text-xs);
    color: var(--neutral-700);
    text-align: left;
    background: none;
    border: none;
    border-radius: var(--radius-md);
    cursor: pointer;

    &:hover {
      background: var(--neutral-50);
    }
  }

  &-drop-dot {
    width: 7px;
    height: 7px;
    flex-shrink: 0;
    border-radius: 50%;
  }
}
.val-text {
  padding: 2px 8px;
}

.work-days {
  margin-left: 4px;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.member-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-right: 4px;
  padding: 2px 6px;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background .1s;

  &:hover {
    background: var(--neutral-50);

    .member-link-name {
      color: var(--primary-600);
      text-decoration: underline;
    }
  }

  &-name {
    font-size: var(--text-sm);
    color: var(--neutral-800);
  }
}

.btn-assign-me {
  padding: 2px 10px;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--primary-600);
  background: transparent;
  border: 1px dashed var(--neutral-300);
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: all .1s;

  &:hover {
    background: var(--primary-50);
    border-color: var(--primary-400);
    border-style: solid;
  }
}

.text-muted {
  color: var(--neutral-500);
}

.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  border: none;
}

.proj {
  &-chip {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--neutral-800);
  }

  &-dot {
    width: 10px;
    height: 10px;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
  }
}

.tag {
  padding: 2px 8px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-600);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-full);

  &-list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  &-clickable {
    cursor: pointer;
    transition: all .1s;

    &:hover {
      color: var(--primary-600);
      background: var(--primary-50);
      border-color: var(--primary-200);
    }
  }
}

.divider {
  height: 1px;
  margin: var(--space-3) 0;
  background: var(--neutral-100);
}

.desc {
  &-toolbar {
    display: flex;
    gap: 4px;
    margin-bottom: var(--space-2);
  }

  &-toggle {
    padding: 3px 10px;
    font: inherit;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--neutral-500);
    background: var(--neutral-0);
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: all .1s;

    &:hover {
      color: var(--neutral-700);
      background: var(--neutral-50);
    }

    &.active {
      color: var(--primary-600);
      background: var(--primary-50);
      border-color: var(--primary-200);
    }
  }
}

.desc-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

.collapsible-header {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;
  margin-bottom: var(--space-1);

  &:hover .collapsible-chev {
    color: var(--neutral-700);
  }
}

.collapsible-chev {
  color: var(--neutral-400);
  transition: transform .15s;
  flex-shrink: 0;

  &.is-collapsed {
    transform: rotate(-90deg);
  }
}

.props-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

.description {
  font-size: var(--text-sm);
  line-height: 1.7;
  color: var(--neutral-700);
  word-break: break-word;

  :deep(.jira-table) {
    margin: var(--space-2) 0;
    font-size: var(--text-sm);
    border-collapse: collapse;
  }

  :deep(.jira-table th),
  :deep(.jira-table td) {
    padding: 4px 8px;
    text-align: left;
    border: 1px solid var(--neutral-200);
  }

  :deep(.jira-table th) {
    font-weight: 600;
    background: var(--neutral-50);
  }

  :deep(p) {
    margin: 0 0 var(--space-2) 0;
    line-height: 1.6;
  }

  :deep(ul),
  :deep(ol) {
    margin: 0 0 var(--space-2) 0;
    padding-left: var(--space-5);
  }

  :deep(blockquote) {
    padding-left: var(--space-3);
    color: var(--neutral-500);
    border-left: 3px solid var(--neutral-200);
  }

  :deep(code) {
    padding: 1px 4px;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    background: var(--neutral-50);
    border-radius: 3px;
  }

  :deep(pre) {
    padding: var(--space-3);
    overflow-x: auto;
    background: var(--neutral-50);
    border-radius: var(--radius-md);
  }

  :deep(a) {
    color: var(--primary-500);
    text-decoration: underline;
    cursor: pointer;
  }

  :deep(a:hover) {
    color: var(--primary-600);
  }

  :deep(img) {
    max-width: 100%;
    height: auto;
    margin: var(--space-2) 0;
    border-radius: var(--radius-md);
    cursor: zoom-in;
    transition: opacity .15s;
  }

  :deep(img:hover) {
    opacity: 0.85;
  }
}

/* ── History Panel ── */
.history {
  &-header {
    flex-shrink: 0;
    padding: var(--space-2) var(--space-4);
    font-size: var(--text-xxs);
    font-weight: 600;
    color: var(--neutral-500);
    text-transform: uppercase;
    letter-spacing: .04em;
    border-bottom: 1px solid var(--neutral-100);
  }

  &-list {
    flex: 1;
    padding: var(--space-3);
    overflow-y: auto;
  }

  &-empty {
    padding: var(--space-4);
    font-size: var(--text-xs);
  }

  &-item {
    position: relative;
    display: flex;
    gap: var(--space-2);
    padding: var(--space-2) 0;

    &:not(:last-child)::before {
      content: '';
      position: absolute;
      top: 28px;
      bottom: -4px;
      left: 11px;
      width: 1px;
      background: var(--neutral-200);
    }
  }

  &-icon {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--neutral-500);
    background: var(--neutral-100);
    border-radius: 50%;

    &.created {
      color: var(--success-base);
      background: var(--success-light);
    }

    &.status_changed {
      color: var(--primary-500);
      background: var(--primary-50);
    }

    &.assigned {
      color: var(--warning-dark);
      background: var(--warning-light);
    }

    &.release_linked {
      color: var(--info-base);
      background: var(--info-light);
    }

    &.updated {
      color: var(--neutral-500);
      background: var(--neutral-100);
    }

    &.sub_issue_added {
      color: var(--success-base);
      background: var(--success-light);
    }

    &.sub_issue_removed {
      color: var(--danger-dark);
      background: var(--danger-light);
    }
  }

  &-content {
    flex: 1;
    min-width: 0;
  }

  &-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin-bottom: 1px;
  }

  &-user {
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--neutral-900);

    &-link {
      position: relative;
      color: var(--primary-500);
      cursor: pointer;
      transition: color .1s;
      z-index: 1;

      &:hover {
        color: var(--primary-600);
        text-decoration: underline;
      }
    }
  }

  &-time {
    flex-shrink: 0;
    font-size: var(--text-xxs);
    color: var(--neutral-500);
  }

  &-desc {
    font-size: var(--text-xs);
    line-height: 1.4;
    color: var(--neutral-500);
  }
}

.comment-user-link {
  color: var(--primary-500);
  cursor: pointer;
  transition: color .1s;

  &:hover {
    color: var(--primary-600);
    text-decoration: underline;
  }
}

// .comment-content rules moved to the non-scoped <style> block at the end of the file.
// markdown output inside v-html misses scope id matching.
/* ── parent issue section ── */
.pi {
  &-wrap {
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--neutral-100);
  }

  &-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--space-1);
  }

  &-label {
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--neutral-500);
  }

  &-action-btn {
    border: none;
    background: none;
    color: var(--primary-500);
    font-size: var(--text-xs);
    font-weight: 500;
    cursor: pointer;
    padding: 2px 8px;
    border-radius: var(--radius-md);
    transition: background .1s;

    &:hover {
      background: var(--primary-50);
    }

    &:disabled {
      color: var(--neutral-300);
      cursor: not-allowed;
      background: transparent;
    }
  }

  &-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 4px 0;
    font-size: var(--text-sm);
    border-radius: var(--radius-sm);
    cursor: pointer;

    &:hover {
      background: var(--neutral-25);
    }
  }

  &-code {
    width: 72px;
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--neutral-500);
  }

  &-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--neutral-800);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &-assignee {
    flex-shrink: 0;
    font-size: var(--text-xs);
    color: var(--neutral-500);
  }
}


/* ── Comments ── */
.comments {
  &-section {
    margin-top: var(--space-6);
    padding-top: var(--space-4);
    border-top: 1px solid var(--neutral-100);
  }

  &-header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--neutral-800);
  }

  &-count {
    padding: 1px 7px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--neutral-500);
    background: var(--neutral-50);
    border-radius: var(--radius-full);
  }

  &-empty {
    padding: var(--space-6) 0;
  }
}

/* ── comment input fixed at bottom ── */
.comment {
  &-input-wrap {
    display: flex;
    gap: var(--space-2);
    margin-bottom: var(--space-4);
  }

  &-input-fixed {
    display: flex;
    align-items: flex-end;
    flex-shrink: 0;
    gap: var(--space-2);
    padding: var(--space-3);
    border-top: 1px solid var(--neutral-100);
  }

  &-avatar {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--text-xs);
    font-weight: 600;
    color: #fff;
    border-radius: var(--radius-full);

    &-link {
      cursor: pointer;

      &:hover {
        filter: brightness(0.9);
      }
    }
  }

  &-textarea {
    width: 100%;
    min-height: 48px;
    padding: var(--space-2) var(--space-3) var(--space-1);
    font-family: var(--font-body);
    font-size: var(--text-sm);
    line-height: 1.5;
    color: var(--neutral-800);
    resize: vertical;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    transition: border-color .15s;

    &:focus {
      border-color: var(--primary-400);
      box-shadow: 0 0 0 2px var(--primary-50);
      outline: none;
    }

    &::placeholder {
      color: var(--neutral-400);
    }
  }

  &-submit {
    display: inline-flex;
    align-items: center;
    align-self: flex-end;
    gap: 4px;
    padding: 5px 14px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: #fff;
    background: var(--primary-500);
    border: none;
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: background .15s;

    &:hover:not(:disabled) {
      background: var(--primary-600);
    }

    &:disabled {
      opacity: .5;
      cursor: not-allowed;
    }
  }

  &-item {
    display: flex;
    gap: var(--space-2);
    padding: var(--space-4) 0;

    + .comment-item {
      border-top: 1px solid var(--neutral-50);
    }

    &:hover .comment-actions {
      opacity: 1;
    }
  }

  &-body {
    flex: 1;
    min-width: 0;
  }

  &-meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: 2px;

    strong {
      font-size: var(--text-xs);
      color: var(--neutral-800);
    }

    span {
      font-size: var(--text-xxs);
      color: var(--neutral-500);
    }
  }

  &-content {
    font-size: var(--text-sm);
    line-height: 1.5;
    color: var(--neutral-700);
    word-break: break-word;
    padding: var(--space-2) 0 0;

    :deep(.mention-tag) {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      vertical-align: middle;
      padding: 0 6px 0 3px;
      font-size: var(--text-xs);
      font-weight: 600;
      color: var(--primary-600);
      background: var(--primary-50);
      border-radius: 999px;
      cursor: pointer;
      transition: background .1s;

      &:hover {
        background: var(--primary-100);
      }
    }
    :deep(.mention-ava) {
      width: 16px;
      height: 16px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-size: 9px;
      font-weight: 600;
      line-height: 1;
      text-transform: uppercase;
    }
  }

  &-actions {
    display: flex;
    gap: 2px;
    margin-left: auto;
    opacity: 0;
    transition: opacity .15s;
  }

  &-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px;
    font-size: var(--text-xxs);
    color: var(--neutral-500);
    background: none;
    border: none;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: all .1s;

    &:hover {
      color: var(--neutral-700);
      background: var(--neutral-50);
    }

    &.danger:hover {
      color: var(--danger-base);
      background: var(--danger-light);
    }
  }

  &-edit-area {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  &-edit-btns {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-1);
  }

  &-cancel {
    padding: 5px 14px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--neutral-500);
    background: none;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: all .15s;

    &:hover {
      background: var(--neutral-50);
    }
  }
}

.mention-wrap { position: relative; }

/* ── Mobile Tab (hidden on desktop) ── */
.mobile-tab-bar,
.mobile-history-section {
  display: none;
}

/* ── Responsive ── */
/* In edit mode (both popup and page), once the edit area gets narrow we hide the right info panel so
   the form takes the full width — a single column, like the create screen. The decision is made
   against the .modal-split container width, not the viewport (see container-type below).
   The right panel is ~300px, so at split ≤ 900px showing it would leave the edit body under ~600px.
   The split width doesn't change when the right side is hidden, so there's no flicker or loop.
   View mode is unaffected. */
@container (max-width: 900px) {
  .modal-overlay.mode-edit .modal-right,
  .modal-overlay.mode-edit .right-resizer {
    display: none;
  }
}

@media (max-width: 768px) {
  /* The phone sheet scrolls as one piece: the header is part of the flow and scrolls off the top
     like any other content, leaving the app bar and the sticky title. Nothing is shown or hidden
     mid-scroll, so nothing can jump — the earlier version removed the bar outright and the body
     snapped up by its height. */
  .modal-content {
    overflow-y: auto;
  }
  .modal-header {
    flex-shrink: 0;
  }
  .modal-split {
    overflow: visible;
  }
  .modal-left {
    overflow: visible;
  }
  .modal-left > .modal-body {
    overflow: visible;
  }
  /* The title now pins against .modal-content, which has no padding of its own to cancel — the
     negative offset it carries for the desktop body would clip its top here. The padding gives the
     pinned tag row some air above it; the matching negative margin takes that space back out of the
     flow, so nothing moves while the header is still scrolled into place. */
  .modal-left :deep(.ic-header) {
    top: 0;
    padding-top: var(--space-3);
    margin-top: calc(var(--space-3) * -1);
  }

  .hdr-more {
    position: relative;
  }
  .hdr-more-menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 30;
    min-width: 180px;
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    background: var(--neutral-0);
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);

    .hdr-more-danger { color: var(--danger-base); }
    /* The server-agent actions keep their own layout; only the width is ours. */
    .hdr-more-agent { width: 100%; }
    :deep(.btn) { width: 100%; justify-content: flex-start; }
  }

  /* The header row has no width to spare on a phone, so only 수정 keeps its word. Limited to the
     buttons that carry an icon — 취소 and the server-agent actions are text-only, and collapsing
     those would leave empty boxes. Each of these keeps its title. */
  .modal-header-right .hb-label {
    display: none;
  }
  .modal-header-right .header-btn:not(.header-btn-primary),
  .modal-header-right :deep(.aa-btn) {
    gap: 0;
    padding: 0 8px;
  }
  .modal-header-right :deep(.aa-btn) {
    font-size: 0;
  }

  .modal-overlay {
    padding: 0;
  }

  .modal-content {
    max-width: 100%;
    height: 100vh;
    height: 100dvh;
    border-radius: 0;
  }

  .modal-split {
    flex-direction: column;
  }

  .modal-right,
  .right-resizer {
    display: none;
  }

  /* On mobile the popup is full-screen anyway, so the popup/page switch has no meaning. */
  .view-mode-btn {
    display: none;
  }

  /* show left panel inline info on narrow screens */
  .modal-left :deep(.ic-info-inline) {
    display: block;
  }

  .modal-body {
    /* .ic-header carries no top padding of its own, so without this the tag row butts right up
       against the modal header. Smaller than the desktop inset, but never zero. */
    padding: var(--space-3);
  }

  /* show mobile tab */
  .mobile-tab-bar {
    display: flex;
    gap: 0;
    margin-top: var(--space-3);
    border-top: 1px solid var(--neutral-100);
    border-bottom: 1px solid var(--neutral-100);
  }
  .mobile-tab {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    margin-top: var(--space-1);
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--neutral-500);
    border: none;
    background: none;
    border-bottom: 2px solid transparent;
    cursor: pointer;
    transition: all .15s;
  }
  .mobile-tab.active {
    color: var(--primary-600);
    border-bottom-color: var(--primary-500);
  }

  .mobile-tab-count {
    font-family: var(--font-mono);
    font-size: var(--text-xxs);
    background: var(--neutral-100);
    padding: 0 6px;
    border-radius: var(--radius-full);
    color: var(--neutral-500);
  }

  .mobile-tab.active .mobile-tab-count {
    color: var(--primary-600);
    background: var(--primary-50);
  }

  .mobile-history-section {
    display: block;
    padding-top: var(--space-3);
  }

  .comments-section {
    margin-top: 0;
    padding-top: var(--space-2);
    border-top: none;

    &.mobile-hidden {
      display: none;
    }
  }

  /* hide comment header (already shown in the tab) */
  .comments-section .comments-header {
    display: none;
  }
}

</style>

<!--
  Comment markdown output (.comment-content) is inserted via v-html, so no scope id is assigned automatically.
  Scoped CSS can miss matches due to differing scope ids between dev and prod builds, so this lives in a plain non-scoped block.
  Impact is limited to inside .comment-content.
-->
<style lang="scss">
.comment-content {
  font-size: var(--text-sm);
  line-height: 1.5;
  word-break: break-word;

  p,
  ul,
  ol,
  blockquote,
  pre,
  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    margin: 0;
  }
  // apply minimal gap only between adjacent sibling blocks.
  * + p,
  * + ul,
  * + ol,
  * + blockquote,
  * + pre,
  * + h1,
  * + h2,
  * + h3,
  * + h4,
  * + h5,
  * + h6 {
    margin-top: 6px;
  }
  ul,
  ol {
    padding-left: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  // line-height 1.6 for wrapped text inside li. keep li outer margin 0 to avoid extra space between items.
  // (when a li fits on one line, the distance to the next li equals one line-height unit = natural single-line spacing)
  li {
    margin: 0;
    line-height: 1.6;
  }
  li > p {
    margin: 0;
    line-height: 1.6;
  }
  li > p + p {
    margin-top: 4px;
  }
  li > ul,
  li > ol {
    margin-top: 0;
  }
  blockquote {
    padding-left: var(--space-3);
    color: var(--neutral-500);
    border-left: 3px solid var(--neutral-200);
  }
  code {
    padding: 1px 4px;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    background: var(--neutral-50);
    border-radius: 3px;
  }
  pre {
    padding: var(--space-3);
    overflow-x: auto;
    background: var(--neutral-50);
    border-radius: var(--radius-md);
  }
  a {
    color: var(--primary-500);
    text-decoration: underline;
    cursor: pointer;

    &:hover {
      color: var(--primary-600);
    }
  }
  // Markdown tables had no styling here at all, so a GFM table rendered as an unbordered blob.
  // Same metrics as the issue body's table.
  table {
    margin: 6px 0;
    font-size: var(--text-sm);
    border-collapse: collapse;
  }
  th,
  td {
    padding: 4px 8px;
    text-align: left;
    border: 1px solid var(--neutral-200);
  }
  th {
    font-weight: 600;
    background: var(--neutral-50);
  }
}
</style>
