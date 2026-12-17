<template>
  <div class="org-settings settings-wrap">
    <div class="settings-cols">
    <!-- Left: system-wide org management + creation (master/platform_admin) -->
    <div class="settings-col">
      <section v-if="canManage" class="card sec-allorgs" :class="{ 'sec-collapsed': isSecCollapsed('allorgs') }">
        <div class="card-head sec-head">
          <h2 class="card-title sec-toggle" @click="toggleSec('allorgs')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('buildings')"></svg> {{ t('views.orgSettings.allOrgs') }} <span class="card-count">{{ allOrgs.length }}</span><svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <button type="button" class="btn btn-primary btn-sm" @click="showCreate = true">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('plus')"></svg>
            <span>{{ t('views.orgSettings.newOrg') }}</span>
          </button>
        </div>
        <p class="hint">{{ t('views.orgSettings.allOrgsHint') }}</p>
        <div v-if="allOrgs.length" class="org-filters">
          <input v-model="orgSearch" type="text" class="field org-search" :placeholder="t('views.orgSettings.orgSearchPlaceholder')" />
        </div>
        <ul v-if="pagedOrgs.length" class="org-list">
          <li v-for="o in pagedOrgs" :key="o.id">
            <div class="org-row" :class="{ active: o.id === activeOrgId, 'is-archived': o.archived }">
              <button type="button" class="org-row__select" @click="enterOrg(o.id)">
                <span class="org-row__avatar avatar" :style="{ backgroundColor: o.avatarUrl ? 'transparent' : (o.avatarColor || colorOf(o.id)) }">
                  <img v-if="o.avatarUrl" :src="o.avatarUrl" alt="" />
                  <template v-else>{{ (o.name || o.slug || '?').charAt(0).toUpperCase() }}</template>
                </span>
                <span class="org-row__text">
                  <span class="org-row__name">{{ o.name || o.slug }}<span v-if="o.archived" class="org-row__badge">{{ t('views.orgSettings.archivedBadge') }}</span><span v-else-if="o.hasMaster === false" class="org-row__badge" :title="t('views.orgSettings.noMasterHint')">{{ t('views.orgSettings.noMasterBadge') }}</span></span>
                  <span class="org-row__meta"><code>{{ o.slug }}</code> · {{ o.planTier || 'free' }} · {{ t('views.userManage.totalN', { n: o.memberCount || 0 }) }}</span>
                </span>
                <span v-if="o.id === activeOrgId" class="org-row__current">{{ t('views.orgSettings.managing') }}</span>
              </button>
              <div v-if="!o.system && o.slug !== '_'" class="org-row__actions">
                <button v-if="!o.archived" type="button" class="btn-mini" :disabled="orgBusyId === o.id" @click="archiveOrg(o, true)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('archive')"></svg>{{ t('views.orgSettings.archive') }}</button>
                <template v-else>
                  <button type="button" class="btn-mini" :disabled="orgBusyId === o.id" @click="archiveOrg(o, false)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('rotate-ccw')"></svg>{{ t('views.orgSettings.restore') }}</button>
                  <button type="button" class="btn-mini danger" :disabled="orgBusyId === o.id" @click="openPurgeOrg(o)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('trash')"></svg>{{ t('views.orgSettings.purge') }}</button>
                </template>
              </div>
            </div>
          </li>
        </ul>
        <p v-else-if="allOrgs.length" class="ui-empty empty">{{ t('views.orgSettings.orgsNoMatch') }}</p>
        <p v-else class="ui-empty empty">{{ orgsError || t('views.orgSettings.noOrgs') }}</p>
        <div v-if="orgTotalPages > 1" class="pager">
          <button type="button" class="btn-mini" :disabled="orgPage <= 1" @click="orgPage = Math.max(1, orgPage - 1)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-left')"></svg>{{ t('common.prev') }}</button>
          <span class="pager-info">{{ orgPage }} / {{ orgTotalPages }}</span>
          <button type="button" class="btn-mini" :disabled="orgPage >= orgTotalPages" @click="orgPage = Math.min(orgTotalPages, orgPage + 1)">{{ t('common.next') }}<svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-right')"></svg></button>
        </div>
      </section>

      <Teleport to="body">
      <div v-if="showCreate" class="modal-overlay" :style="{ zIndex: createZ }" @click.self="requestCloseCreate()">
        <div class="modal create-modal">
        <div class="modal-head" v-drag-handle>
          <h2 class="card-title">{{ t('views.orgSettings.createTitle') }}</h2>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseCreate()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <form class="org-form" @submit.prevent="onCreate">
          <div class="form-field">
            <label for="new-org-slug">slug</label>
            <input
              id="new-org-slug"
              v-model="newOrgSlug"
              type="text"
              class="field"
              :pattern="SLUG_PATTERN"
              required
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('views.orgSettings.slugPlaceholder')"
            />
            <small class="form-help">{{ t('views.orgSettings.slugHelp') }}</small>
          </div>
          <div class="form-field">
            <label for="new-org-name">{{ t('views.orgSettings.orgNameLabel') }}</label>
            <input
              id="new-org-name"
              v-model="newOrgName"
              type="text"
              class="field"
              required
              :placeholder="t('views.orgSettings.orgNamePlaceholder')"
            />
          </div>
          <div class="form-field">
            <label>{{ t('views.orgSettings.langLabel') }}</label>
            <label class="lang-field" :title="t('views.orgSettings.langLabel')">
              <LangIcon class="lang-field-icon" :size="14" />
              <select class="lang-select" v-model="newOrgLang">
                <option v-for="l in EMAIL_LANGS" :key="l" :value="l">{{ t('views.emailTemplates.lang.' + l) }}</option>
              </select>
            </label>
          </div>
          <div class="form-field">
            <label class="seed-check">
              <input type="checkbox" v-model="newOrgSeedSample" />
              <span>{{ t('views.orgSettings.seedSample') }}</span>
            </label>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary" :disabled="creating">
              <span v-if="creating" class="btn-spin"></span>{{ creating ? t('views.orgSettings.creating') : t('views.orgSettings.createSubmit') }}
            </button>
            <p v-if="createError" class="msg msg-error">{{ createError }}</p>
          </div>
        </form>
        </div>
      </div>
      </Teleport>

      <section v-if="org" class="card sec-info" :class="{ 'sec-collapsed': isSecCollapsed('info') }">
        <div class="card-head sec-head">
          <h2 class="card-title sec-toggle" @click="toggleSec('info')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('info')"></svg> {{ t('views.orgSettings.infoTitle') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <button v-if="canEditInfo" type="button" class="btn btn-ghost btn-sm" @click="showEditInfo = true"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('edit')"></svg>{{ t('views.orgSettings.change') }}</button>
        </div>
        <div class="org-info-head">
          <span class="org-info-avatar" :style="{ backgroundColor: org.avatarUrl ? 'transparent' : (org.avatarColor || colorOf(org.id)) }">
            <img v-if="org.avatarUrl" :src="org.avatarUrl" alt="" />
            <template v-else>{{ (org.name || org.slug || '?').charAt(0).toUpperCase() }}</template>
          </span>
          <div class="org-info-name">{{ org.name }}</div>
        </div>
        <dl class="info-list">
          <div class="info-row"><dt>{{ t('views.orgSettings.fieldName') }}</dt><dd>{{ org.name }}</dd></div>
          <div class="info-row"><dt>slug</dt><dd><code>{{ org.slug }}</code></dd></div>
          <div class="info-row"><dt>{{ t('views.orgSettings.fieldId') }}</dt><dd><code>{{ org.id }}</code></dd></div>
          <div class="info-row"><dt>{{ t('views.orgSettings.fieldPlan') }}</dt><dd>{{ org.planTier || 'free' }}</dd></div>
          <div class="info-row"><dt>{{ t('views.orgSettings.fieldCreatedAt') }}</dt><dd>{{ formatDate(org.createdAt) }}</dd></div>
          <div class="info-row"><dt>{{ t('views.orgSettings.fieldEmailLang') }}</dt>
            <dd>
              <span class="lang-field">
                <LangIcon class="lang-field-icon" :size="14" />
                {{ t('views.emailTemplates.lang.' + (org.emailLang || 'ko')) }}
              </span>
            </dd>
          </div>
          <div v-if="!isStandalone" class="info-row"><dt>{{ t('views.orgSettings.fieldPwExpire') }}</dt>
            <dd>{{ (Number(org.passwordExpireDays) || 0) ? t('views.orgSettings.pwExpireDaysN', { days: Number(org.passwordExpireDays) }) : t('views.orgSettings.pwExpireNever') }}</dd>
          </div>
          <div v-if="!isStandalone" class="info-row"><dt>{{ t('views.orgSettings.inviteLink') }}</dt>
            <dd class="invite-cell">
              <button type="button" class="btn btn-primary btn-sm btn-invite-link" :disabled="generatingLink" @click="createInviteLink">
                <span v-if="generatingLink" class="btn-spin"></span>{{ t('views.orgSettings.createLink') }}
              </button>
            </dd>
          </div>
          <div v-if="generatedLink && !isStandalone" class="info-row"><dt></dt>
            <dd class="invite-cell">
              <code class="invite-link">{{ generatedLink }}</code>
              <button type="button" class="btn btn-ghost btn-sm" @click="copyGeneratedLink">{{ genCopyDone ? t('views.orgSettings.copied') : t('views.orgSettings.copy') }}</button>
            </dd>
          </div>
          <div v-if="generatedLink && !isStandalone" class="info-row"><dt></dt><dd class="invite-hint">{{ t('views.orgSettings.createLinkHint') }}</dd></div>
        </dl>
      </section>

      <section v-if="canEditSlug" class="card sec-slug" :class="{ 'sec-collapsed': isSecCollapsed('slug') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('slug')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('link')"></svg> {{ t('views.orgSettings.slugChangeTitle') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgSettings.slugChangeHint') }}</p>
        <form class="slug-form" @submit.prevent="saveSlug">
          <input
            v-model="newSlug"
            type="text"
            class="field"
            pattern="^[a-z0-9]([a-z0-9\-]{0,28}[a-z0-9])?$"
            required
            :placeholder="t('views.orgSettings.newSlugPlaceholder')"
            @input="onSlugInput"
          />
          <button type="submit" class="btn btn-primary" :disabled="saving || newSlug === org?.slug || checkingSlug || slugTaken">
            <span v-if="saving" class="btn-spin"></span>{{ saving ? t('views.orgSettings.changing') : t('views.orgSettings.change') }}
          </button>
        </form>
        <div class="slug-preview">
          <div class="preview-row">
            <span class="preview-label">{{ t('views.orgSettings.current') }}</span>
            <code class="preview-current">{{ origin }}/{{ org?.slug }}/issues/FON-1</code>
          </div>
          <div v-if="newSlug && newSlug !== org?.slug" class="preview-row">
            <span class="preview-label">{{ t('views.orgSettings.after') }}</span>
            <code :class="['preview-new', slugTaken ? 'preview-invalid' : '']">{{ origin }}/{{ newSlug }}/issues/FON-1</code>
          </div>
        </div>
        <p v-if="checkingSlug" class="msg msg-muted">{{ t('views.orgSettings.checkingSlug') }}</p>
        <p v-else-if="slugTaken" class="msg msg-error">{{ t('views.orgSettings.slugTaken', { slug: newSlug }) }}</p>
        <p v-else-if="newSlug && newSlug !== org?.slug && slugChecked" class="msg msg-ok">{{ t('views.orgSettings.slugAvailable') }}</p>
        <p v-if="slugMessage" :class="['msg', slugError ? 'msg-error' : 'msg-ok']">{{ slugMessage }}</p>
      </section>

      <section v-if="canManageOrg && !isStandalone" class="card sec-desktop" :class="{ 'sec-collapsed': isSecCollapsed('desktop') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('desktop')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('rocket')"></svg> {{ t('views.orgSettings.desktop.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgSettings.desktop.hint') }}</p>
        <form class="desktop-form" @submit.prevent="saveDesktopApp">
          <label class="desktop-row">
            <span class="desktop-label">{{ t('views.orgSettings.desktop.version') }}</span>
            <input v-model="desktopForm.version" type="text" class="field" maxlength="40" :placeholder="t('views.orgSettings.desktop.versionPlaceholder')" />
          </label>
          <label class="desktop-row">
            <span class="desktop-label">{{ t('views.orgSettings.desktop.macUrl') }}</span>
            <input v-model="desktopForm.macUrl" type="url" class="field" :placeholder="t('views.orgSettings.desktop.urlPlaceholder')" />
          </label>
          <label class="desktop-row">
            <span class="desktop-label">{{ t('views.orgSettings.desktop.winUrl') }}</span>
            <input v-model="desktopForm.winUrl" type="url" class="field" :placeholder="t('views.orgSettings.desktop.urlPlaceholder')" />
          </label>
          <label class="desktop-row">
            <span class="desktop-label">{{ t('views.orgSettings.desktop.releaseNotesUrl') }}</span>
            <input v-model="desktopForm.releaseNotesUrl" type="url" class="field" :placeholder="t('views.orgSettings.desktop.urlPlaceholder')" />
          </label>
          <div class="desktop-actions">
            <button type="submit" class="btn btn-primary" :disabled="desktopSaving">
              <span v-if="desktopSaving" class="btn-spin"></span>{{ desktopSaving ? t('views.orgSettings.saving') : t('views.orgSettings.save') }}
            </button>
            <p v-if="desktopMessage" :class="['msg', desktopError ? 'msg-error' : 'msg-ok']">{{ desktopMessage }}</p>
          </div>
        </form>
        <p class="hint">{{ t('views.orgSettings.desktop.publishHint') }}</p>
      </section>

      <!-- Extra entries on the downloads page (IST-56). Every change saves the whole list at once,
           the same way the sidebar menu section below does. -->
      <section v-if="canManageOrg && !isStandalone" class="card sec-dlitems" :class="{ 'sec-collapsed': isSecCollapsed('downloadItems') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('downloadItems')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('download')"></svg> {{ t('views.orgSettings.downloadItems.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgSettings.downloadItems.hint') }}</p>
        <div class="nav-list">
          <p v-if="!dlItems.length" class="hint">{{ t('views.orgSettings.downloadItems.empty') }}</p>
          <div
            v-for="(item, idx) in dlItems"
            :key="item.id"
            class="item-row nav-row"
            :class="{
              dragging: dlDragId === item.id,
              'drop-before': dlDrop?.id === item.id && dlDrop?.pos === 'before',
              'drop-after': dlDrop?.id === item.id && dlDrop?.pos === 'after',
            }"
            draggable="true"
            @dragstart="onDlDragStart(item.id, $event)"
            @dragover.prevent="onDlDragOver(item.id, $event)"
            @dragleave="dlDrop?.id === item.id && (dlDrop = null)"
            @drop.prevent="onDlDrop(item.id)"
            @dragend="dlDragId = null; dlDrop = null"
          >
            <span class="drag-handle" :title="t('views.orgSettings.downloadItems.dragToReorder')">
              <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
                <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
              </svg>
            </span>
            <svg v-if="'fill' in platformMark(item.type)" class="nav-row-icon" viewBox="0 0 24 24" fill="currentColor"><path :d="(platformMark(item.type) as { fill: string }).fill" /></svg>
            <svg v-else class="nav-row-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="(platformMark(item.type) as { stroke: string }).stroke"></svg>
            <div class="dl-item-text">
              <strong class="nav-row-label dl-item-title">{{ item.title }}</strong>
              <span class="dl-item-meta">
                <span class="nav-row-badge">{{ t(`views.downloads.itemType.${item.type}`) }}<template v-if="item.version"> · v{{ item.version }}</template></span>
                <code class="nav-row-url dl-item-url" :title="item.url">{{ item.url }}</code>
              </span>
            </div>
            <div class="nav-row-actions">
              <button type="button" class="btn-action icon-only" :disabled="idx === 0 || dlSaving" :title="t('views.orgSettings.downloadItems.moveUp')" :aria-label="t('views.orgSettings.downloadItems.moveUp')" @click="moveDlItem(idx, -1)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-up')"></svg>
              </button>
              <button type="button" class="btn-action icon-only" :disabled="idx === dlItems.length - 1 || dlSaving" :title="t('views.orgSettings.downloadItems.moveDown')" :aria-label="t('views.orgSettings.downloadItems.moveDown')" @click="moveDlItem(idx, 1)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg>
              </button>
              <button type="button" class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="openDlForm(item)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
              </button>
              <button type="button" class="btn-action danger icon-only" :disabled="dlSaving" :title="t('common.delete')" :aria-label="t('common.delete')" @click="removeDlItem(item)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
              </button>
            </div>
          </div>
        </div>

        <form v-if="dlForm" class="nav-link-form" @submit.prevent="submitDlForm">
          <div class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.downloadItems.type') }}</span>
            <ComboSelect v-model="dlForm.type" :options="dlTypeOptions" />
          </div>
          <label class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.downloadItems.itemTitle') }}</span>
            <input v-model="dlForm.title" type="text" class="field" maxlength="80" required :placeholder="t('views.orgSettings.downloadItems.titlePlaceholder')" />
          </label>
          <label class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.downloadItems.version') }}</span>
            <input v-model="dlForm.version" type="text" class="field" maxlength="40" :placeholder="t('views.orgSettings.downloadItems.versionPlaceholder')" />
          </label>
          <label class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.downloadItems.url') }}</span>
            <input v-model="dlForm.url" type="url" class="field" maxlength="2048" required :placeholder="t('views.orgSettings.downloadItems.urlPlaceholder')" />
          </label>
          <div class="nav-actions">
            <button type="submit" class="btn btn-primary" :disabled="dlSaving">
              <span v-if="dlSaving" class="btn-spin"></span>{{ t('views.orgSettings.save') }}
            </button>
            <button type="button" class="btn btn-text" @click="dlForm = null">{{ t('common.cancel') }}</button>
          </div>
        </form>

        <div class="nav-actions">
          <button v-if="!dlForm" type="button" class="btn btn-primary" :disabled="dlItems.length >= DL_MAX_ITEMS" @click="openDlForm()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
            {{ t('views.orgSettings.downloadItems.add') }}
          </button>
          <p v-if="dlMessage" :class="['msg', dlError ? 'msg-error' : 'msg-ok']">{{ dlMessage }}</p>
        </div>
      </section>

      <section v-if="org && canManageOrg" class="card sec-holidays" :class="{ 'sec-collapsed': isSecCollapsed('holidays') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('holidays')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('calendar')"></svg> {{ t('views.orgSettings.holidays.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgSettings.holidays.hint') }}</p>
        <OrgHolidaySettings :org-id="org.id" :holidays="org.holidays" :holiday-country="org.holidayCountry" :daily-quota-hours="org.dailyQuotaHours" @updated="onHolidaysUpdated" />
      </section>

      <section v-if="org && canTransferOrg" class="card sec-transfer" :class="{ 'sec-collapsed': isSecCollapsed('transfer') }" data-test="org-transfer">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('transfer')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('download')"></svg> {{ t('views.orgTransfer.sectionTitle') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgTransfer.sectionHint') }}</p>
        <div class="flex gap-2">
          <button type="button" class="btn btn-ghost btn-sm" data-test="org-export-open" @click="orgExportOpen = true">{{ t('views.orgTransfer.exportAction') }}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-test="org-import-open" @click="orgImportOpen = true">{{ t('views.orgTransfer.importAction') }}</button>
        </div>
        <OrgExportModal v-if="orgExportOpen" @close="orgExportOpen = false" />
        <OrgImportModal v-if="orgImportOpen" @close="orgImportOpen = false" @imported="onOrgImported" />
      </section>

      <section v-if="canEditEnv && !isStandalone" class="card sec-env" :class="{ 'sec-collapsed': isSecCollapsed('env') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('env')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('settings')"></svg> {{ t('views.orgSettings.env.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgSettings.env.hint') }}</p>
        <form class="env-form" @submit.prevent="saveEnvVars">
          <textarea v-model="envText" class="field env-textarea" rows="8" spellcheck="false" autocapitalize="off" autocomplete="off" :placeholder="t('views.orgSettings.env.placeholder')"></textarea>
          <div class="env-actions">
            <button type="submit" class="btn btn-primary" :disabled="envSaving">
              <span v-if="envSaving" class="btn-spin"></span>{{ envSaving ? t('views.orgSettings.saving') : t('views.orgSettings.save') }}
            </button>
            <p v-if="envMessage" :class="['msg', envError ? 'msg-error' : 'msg-ok']">{{ envMessage }}</p>
          </div>
        </form>
      </section>

      <section v-if="canManageOrg" class="card sec-nav" :class="{ 'sec-collapsed': isSecCollapsed('nav') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('nav')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('menu')"></svg> {{ t('views.orgSettings.nav.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <p class="hint">{{ t('views.orgSettings.nav.hint') }}</p>
        <div class="nav-list">
          <div
            v-for="row in navRows"
            :key="row.key"
            class="item-row nav-row"
            :class="{
              dragging: navDragKey === row.key,
              'is-folder': !!row.folder,
              'nav-child-row': !!row.parentId,
              'drop-before': navDrop?.key === row.key && navDrop?.pos === 'before',
              'drop-after': navDrop?.key === row.key && navDrop?.pos === 'after',
              'drop-inside': navDrop?.key === row.key && navDrop?.pos === 'inside',
            }"
            draggable="true"
            @dragstart="onNavDragStart(row, $event)"
            @dragover.prevent="onNavDragOver(row, $event)"
            @dragleave="navDrop?.key === row.key && (navDrop = null)"
            @drop.prevent="onNavDrop(row)"
            @dragend="onNavDragEnd"
          >
            <span class="drag-handle" :title="t('views.orgSettings.nav.dragToReorder')">
              <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
                <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
              </svg>
            </span>
            <svg class="nav-row-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="menuIcon(row.icon)"></svg>
            <strong class="nav-row-label">{{ row.label }}</strong>
            <code v-if="row.link" class="nav-row-url">{{ row.link.url }}</code>
            <span v-else class="nav-row-badge">{{ row.folder ? t('views.orgSettings.nav.folder') : t('views.orgSettings.nav.builtin') }}</span>
            <div class="nav-row-actions">
              <button v-if="row.link || row.folder" type="button" class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="row.folder ? openFolderForm(row.folder) : openLinkForm(row.link)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
              </button>
              <button v-if="row.link || row.folder" type="button" class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" @click="row.folder ? removeFolder(row.folder) : removeLink(row.link!)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
              </button>
            </div>
          </div>
        </div>

        <form v-if="folderForm" class="nav-link-form" @submit.prevent="submitFolderForm">
          <label class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.nav.folderLabel') }}</span>
            <input v-model="folderForm.label" type="text" class="field" maxlength="40" required :placeholder="t('views.orgSettings.nav.folderLabelPlaceholder')" />
          </label>
          <div class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.nav.linkIcon') }}</span>
            <div class="nav-icon-grid">
              <button v-for="key in MENU_ICON_KEYS" :key="key" type="button" class="nav-icon-opt" :class="{ active: folderForm.icon === key }" :title="key" @click="folderForm.icon = key">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="menuIcon(key)"></svg>
              </button>
            </div>
          </div>
          <div class="nav-actions">
            <button type="submit" class="btn btn-primary" :disabled="navSaving">
              <span v-if="navSaving" class="btn-spin"></span>{{ t('views.orgSettings.save') }}
            </button>
            <button type="button" class="btn btn-text" @click="folderForm = null">{{ t('common.cancel') }}</button>
          </div>
        </form>

        <form v-if="linkForm" class="nav-link-form" @submit.prevent="submitLinkForm">
          <label class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.nav.linkLabel') }}</span>
            <input v-model="linkForm.label" type="text" class="field" maxlength="40" required :placeholder="t('views.orgSettings.nav.linkLabelPlaceholder')" />
          </label>
          <label class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.nav.linkUrl') }}</span>
            <input v-model="linkForm.url" type="text" class="field" required :placeholder="t('views.orgSettings.nav.linkUrlPlaceholder')" />
          </label>
          <div class="nav-field">
            <span class="nav-field-label">{{ t('views.orgSettings.nav.linkIcon') }}</span>
            <div class="nav-icon-grid">
              <button v-for="key in MENU_ICON_KEYS" :key="key" type="button" class="nav-icon-opt" :class="{ active: linkForm.icon === key }" :title="key" @click="linkForm.icon = key">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="menuIcon(key)"></svg>
              </button>
            </div>
          </div>
          <!-- Only an external address can open elsewhere; an in-app path always navigates in place. -->
          <label v-if="linkIsExternal" class="nav-newtab">
            <input v-model="linkForm.newTab" type="checkbox" />
            <span>{{ t('views.orgSettings.nav.linkNewTab') }}</span>
          </label>
          <div class="nav-actions">
            <button type="submit" class="btn btn-primary" :disabled="navSaving">
              <span v-if="navSaving" class="btn-spin"></span>{{ t('views.orgSettings.save') }}
            </button>
            <button type="button" class="btn btn-text" @click="linkForm = null">{{ t('common.cancel') }}</button>
          </div>
        </form>

        <div class="nav-actions">
          <button v-if="!linkForm" type="button" class="btn btn-primary" @click="openLinkForm()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
            {{ t('views.orgSettings.nav.addLink') }}
          </button>
          <button v-if="!folderForm" type="button" class="btn btn-primary" @click="openFolderForm()">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('folder')"></svg>
            {{ t('views.orgSettings.nav.addFolder') }}
          </button>
          <p v-if="navMessage" :class="['msg', navError ? 'msg-error' : 'msg-ok']">{{ navMessage }}</p>
        </div>
      </section>

      <section v-if="membersInit" class="card sec-members" :class="{ 'sec-collapsed': isSecCollapsed('members') }">
        <h2 class="card-title sec-toggle sec-head" @click="toggleSec('members')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('users')"></svg> {{ t('views.orgSettings.members') }} <span class="card-count">{{ memberTotal }}</span><svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <div class="member-filters">
          <input v-model="memberSearch" type="text" class="field member-search" :placeholder="t('views.orgSettings.memberSearchPlaceholder')" />
          <ComboSelect v-model="memberRoleFilter" class="member-role-filter" :options="memberRoleFilterOptions" />
          <ComboSelect v-model="memberActorFilter" class="member-role-filter" :options="memberActorFilterOptions" />
          <ComboSelect v-if="canManageOrg" v-model="memberStatus" class="member-role-filter" :options="memberStatusOptions" />
        </div>
        <div class="members-table-wrap">
        <table class="members-table">
          <thead>
            <tr><th>{{ t('views.orgSettings.colName') }}</th><th>{{ t('views.orgSettings.colEmail') }}</th><th>{{ t('views.orgSettings.colRole') }}</th><th>{{ t('views.orgSettings.colJoinedAt') }}</th><th v-if="memberStatus === 'withdrawn' && canManageOrg">{{ t('views.orgSettings.colActions') }}</th></tr>
          </thead>
          <tbody>
            <tr v-if="!filteredMembers.length"><td :colspan="memberStatus === 'withdrawn' && canManageOrg ? 5 : 4" class="ui-empty members-empty">{{ t('views.orgSettings.membersNoMatch') }}</td></tr>
            <tr v-for="m in filteredMembers" :key="m.userId">
              <td>
                {{ m.name || '-' }}
                <span v-if="isAgentMember(m)" class="role role-agent">{{ t('views.userManage.actorType.agent') }}</span>
              </td>
              <td>{{ m.email || '-' }}</td>
              <td>
                <!-- Agents have no org-role (owner/admin) concept — read-only so they can't be promoted. -->
                <ComboSelect
                  v-if="canManageOrg && !m.withdrawn && !isAgentMember(m)"
                  chip
                  class="role-combo"
                  :model-value="effectiveRole(m)"
                  :options="roleOptionsFor(m).map((r) => ({ value: r, label: unifiedRoleLabel(r), chipTone: roleTone(r) }))"
                  :disabled="roleSavingId === m.userId || m.userId === authStore.currentUser?.userId || (!authStore.isPlatformAdmin && effectiveRole(m) === 'platform') || (!canEditInfo && effectiveRole(m) === 'owner')"
                  @update:model-value="(v) => setMemberRole(m, v)"
                />
                <span v-else :class="['role', `role-${effectiveRole(m)}`]">{{ unifiedRoleLabel(effectiveRole(m)) }}</span>
              </td>
              <td>{{ formatDate(m.joinedAt) }}</td>
              <td v-if="memberStatus === 'withdrawn' && canManageOrg" class="member-actions">
                <button type="button" class="btn-mini" :disabled="memberActionId === m.userId" @click="restoreMember(m)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('rotate-ccw')"></svg>{{ t('views.orgSettings.memberRestoreBtn') }}</button>
                <button type="button" class="btn-mini danger" :disabled="memberActionId === m.userId" @click="purgeMember(m)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('trash')"></svg>{{ t('views.orgSettings.memberPurgeBtn') }}</button>
              </td>
            </tr>
          </tbody>
        </table>
        </div>
        <div v-if="memberTotalPages > 1" class="pager">
          <button type="button" class="btn-mini" :disabled="memberPage <= 1 || membersLoading" @click="goMemberPage(memberPage - 1)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-left')"></svg>{{ t('common.prev') }}</button>
          <span class="pager-info">{{ memberPage }} / {{ memberTotalPages }}</span>
          <button type="button" class="btn-mini" :disabled="memberPage >= memberTotalPages || membersLoading" @click="goMemberPage(memberPage + 1)">{{ t('common.next') }}<svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-right')"></svg></button>
        </div>
      </section>
    </div>

    <!-- Right: usage · activity log -->
    <div class="settings-col">
      <section v-if="org && usage" class="card sec-usage" :class="{ 'sec-collapsed': isSecCollapsed('usage') }">
        <div class="card-head sec-head">
          <h2 class="card-title sec-toggle" @click="toggleSec('usage')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('pie-chart')"></svg> {{ t('views.orgSettings.usageTitle') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <button type="button" class="btn btn-ghost btn-sm usage-refresh" :disabled="usageRefreshing" @click="loadUsage" :title="t('views.orgSettings.refresh')">
            <span v-if="usageRefreshing" class="btn-spin"></span>
            <svg v-else fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('refresh')"></svg>
            <span>{{ t('views.orgSettings.refresh') }}</span>
          </button>
        </div>
        <div class="usage-grid">
          <div v-for="(it, i) in usageItems" :key="i" class="usage-item" :class="{ flippable: it.breakdown }">
            <div class="usage-flip">
              <div class="usage-face usage-front">
                <span class="usage-num">{{ it.value }}</span>
                <span class="usage-label"><svg v-if="it.icon" class="usage-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon(it.icon)"></svg>{{ it.label }}</span>
              </div>
              <div v-if="it.breakdown" class="usage-face usage-back">
                <div v-for="(b, j) in it.breakdown" :key="j" class="usage-bd-row">
                  <span class="usage-bd-label">{{ b.label }}</span>
                  <span class="usage-bd-value">{{ b.value }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section v-if="org && canManageOrg" class="card sec-activity" :class="{ 'sec-collapsed': isSecCollapsed('activity') }">
        <div class="card-head sec-head">
          <h2 class="card-title sec-toggle" @click="toggleSec('activity')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('history')"></svg> {{ t('views.orgSettings.activityTitle') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <button v-if="activityItems.length" type="button" class="btn btn-sm btn-ghost csv-btn" :disabled="activityCsvBusy" @click="csvRangeOpen = true">
            <span v-if="activityCsvBusy" class="btn-spin"></span>
            <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('download')"></svg>
            {{ t('views.orgSettings.csvDownload') }}
          </button>
        </div>
        <p class="hint">{{ t('views.orgSettings.activityHint') }}</p>
        <div v-if="!activityItems.length && !activityLoading" class="ui-empty empty">{{ t('views.orgSettings.activityEmpty') }}</div>
        <div v-else class="act-tl">
          <div v-for="ev in activityItems" :key="ev.eventId" class="act-tl-item">
            <div class="act-tl-icon" :class="eventTone(ev.eventType)">
              <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="12" height="12" v-html="eventIcon(ev.eventType)"></svg>
            </div>
            <div class="act-tl-body">
              <div class="act-tl-top">
                <span class="act-tl-label">{{ eventLabel(ev.eventType) }}</span>
                <span class="act-tl-time" :title="ev.createdAt" role="button" @click="toggleTime(ev.eventId)">{{ expandedTimes.has(ev.eventId) ? formatDate(ev.createdAt) : activityRelative(ev.createdAt) }}</span>
              </div>
              <div class="act-tl-desc">
                <span class="act-tl-actor">{{ ev.actor && ev.actor.name || ev.userId }}</span><span v-if="ev.meta && ev.meta.name" class="act-tl-target"> · {{ ev.meta.name }}</span><span v-if="ev.meta && ev.meta.invitedBy" class="act-tl-target"> · {{ t('views.orgSettings.invitedByLabel') }}: {{ ev.meta.invitedBy }}</span><span v-if="ev.ip" class="act-tl-ip"> · {{ ev.ip }}</span>
              </div>
            </div>
          </div>
        </div>
        <div v-if="activityNextCursor" class="activity-foot">
          <button type="button" class="btn-mini" :disabled="activityLoading" @click="loadActivity()">
            <span v-if="activityLoading" class="btn-spin"></span><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-down')"></svg>{{ t('views.orgSettings.activityMore') }}
          </button>
        </div>
      </section>

      <p v-if="loadError" class="msg msg-error">{{ loadError }}</p>
    </div>
    </div>

    <!-- Activity log CSV — date range picker -->
    <CsvRangeModal v-if="csvRangeOpen" :busy="activityCsvBusy" @close="csvRangeOpen = false" @confirm="downloadActivityCsv" />

    <OrgInfoEditModal v-if="showEditInfo && org" :org="org" @close="showEditInfo = false" @saved="onInfoSaved" />

    <!-- Org hard-delete modal (count preview + slug confirmation + progress) -->
    <PurgeConfirmModal
      v-if="purgeOrg"
      :title="t('views.orgSettings.purgeTitle', { name: purgeOrg.name || purgeOrg.slug })"
      :message="t('views.orgSettings.purgeMessage', { slug: purgeOrg.slug })"
      :require-match="purgeOrg.slug"
      :confirm-label="t('views.orgSettings.purge')"
      :labels="orgPurgeLabels"
      :keep-info="{ label: t('views.orgSettings.purgeKeepAccounts'), key: 'accountsKept' }"
      :load-preview="loadOrgPurgePreview"
      :run-purge="runOrgPurge"
      @close="purgeOrg = null"
      @done="onOrgPurgeDone"
    />
  </div>
</template>

<script setup lang="ts">
import { isStandalone } from '@/utils/standalone'
import { ref, reactive, computed, onMounted, watch } from 'vue'
import { useToggleModalDismiss } from '@/composables/useModalDismiss'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { get, patch, post, del } from '@/api/client'
import { useOrgStore } from '@/stores/orgStore'
import { useAuthStore } from '@/stores/authStore'
import { useIssueStore } from '@/stores/issueStore'
import { useDialog } from '@/stores/dialogStore'
import OrgInfoEditModal from '@/components/OrgInfoEditModal.vue'
import OrgHolidaySettings from '@/components/OrgHolidaySettings.vue'
import OrgExportModal from '@/components/OrgExportModal.vue'
import OrgImportModal from '@/components/OrgImportModal.vue'
import PurgeConfirmModal from '@/components/PurgeConfirmModal.vue'
import ComboSelect from '@/components/ComboSelect.vue'
import LangIcon from '@/components/LangIcon.vue'
import { downloadCsv, CSV_MAX_ROWS, toLocalTimestamp, collectPagedInRange, type CsvRange } from '@/utils/csv'
import { logPiiExport } from '@/utils/privacy'
import CsvRangeModal from '@/components/CsvRangeModal.vue'
import { actionIcon, menuIcon, MENU_ICON_KEYS } from '@/utils/uiIcons'
import type { OrgNavLink, OrgNavFolder, OrgDownloadItem } from '@/stores/orgStore'
import { DOWNLOAD_ITEM_TYPES, platformMark } from '@/utils/platformMarks'

const { t, locale } = useI18n()
const router = useRouter()
const orgStore = useOrgStore()
const authStore = useAuthStore()
const dialog = useDialog()
// Managing/creating/deleting orgs system-wide is platform_admin only.
const canManage = computed(() => authStore.isPlatformAdmin)
const org = ref<any>(null)
const usage = ref<any>(null)
const members = ref<any[]>([])
const newSlug = ref('')
const saving = ref(false)
const slugMessage = ref<string | null>(null)
const slugError = ref(false)
const loadError = ref<string | null>(null)

const activeOrgId = computed(() => orgStore.activeOrgId)
const canEditSlug = computed(() => orgStore.activeOrgRole === 'owner')
// Org identity (name, avatar, language, password expiry) — owner only, matching ensureOrgOwner on the API.
const canEditInfo = computed(() => orgStore.activeOrgRole === 'owner' || authStore.isPlatformAdmin)
// Day-to-day org administration (members, desktop app, sidebar menu) — the 'admin' org role too.
const canManageOrg = computed(() => orgStore.isOrgAdmin || authStore.isPlatformAdmin)
// IST-89-5: moving the whole org creates projects, so it also needs a master. It works on the active org.
const canTransferOrg = computed(() => canManageOrg.value && authStore.isMaster && org.value?.id === orgStore.activeOrgId)
const orgExportOpen = ref(false)
const orgImportOpen = ref(false)
// What arrived — projects, teams, members, options — is in the stores the rest of the app reads.
async function onOrgImported() {
  orgImportOpen.value = false
  await useIssueStore().loadMeta().catch(() => {})
}
// Env vars reach every client app at sign-in, so they stay with the platform admin.
const canEditEnv = computed(() => authStore.isPlatformAdmin)

const { isSecCollapsed, toggleSec } = useCollapsibleSections('org-settings-collapsed')
const showEditInfo = ref(false)

// After saving info changes: refresh the detail card + the full list with the new values.
async function onInfoSaved(updated: any) {
  org.value = updated
  showEditInfo.value = false
  // Push branding (theme/icon) changes into the active membership → applies immediately to users
  // without a personal preference (authStore watcher).
  await orgStore.fetchMemberships()
  await loadAllOrgs()
}
const origin = computed(() => (typeof window !== 'undefined' ? window.location.origin : ''))

// Have the backend mint a shareable invite link carrying a token (7 days, single use). The static
// /<slug>/signup URL is retired: without a token it can't get past multi-org signup (openSignup=false).
const generatedLink = ref('')
const generatingLink = ref(false)
const genCopyDone = ref(false)
async function createInviteLink() {
  if (generatingLink.value || !org.value?.slug) return
  generatingLink.value = true
  try {
    const data = await post<{ link: string }>('/auth/invite-link', { orgSlug: org.value.slug })
    generatedLink.value = data.link
    genCopyDone.value = false
  } catch (e: any) {
    dialog.alert({ message: e?.message || '' })
  } finally {
    generatingLink.value = false
  }
}
async function copyGeneratedLink() {
  if (!generatedLink.value) return
  try {
    await navigator.clipboard.writeText(generatedLink.value)
    genCopyDone.value = true
    setTimeout(() => { genCopyDone.value = false }, 1500)
  } catch { /* ignore a denied clipboard permission */ }
}

const SLUG_PATTERN = '^[a-z0-9]([a-z0-9\-]{0,28}[a-z0-9])?$'
const SLUG_RE = /^[a-z0-9]([a-z0-9\-]{0,28}[a-z0-9])?$/

// Map an org id to a stable color (avatar background).
function colorOf(orgId: string): string {
  let h = 0
  for (let i = 0; i < orgId.length; i++) h = (h * 31 + orgId.charCodeAt(i)) >>> 0
  return `hsl(${h % 360} 60% 55%)`
}

// Switch the active org — the detail cards on the right (info/slug/members) then manage that org.
function enterOrg(orgId: string) {
  if (orgId === activeOrgId.value) return
  orgStore.setActiveOrgId(orgId)
  // Move the URL slug to the new org along with the active org (otherwise the address keeps the old
  // slug while only the screen changes). Navigate with a full reload so active-org-scoped data
  // (detail, members, …) is fetched again.
  const slug = allOrgs.value.find((o) => o.id === orgId)?.slug || orgStore.activeSlug
  if (slug) window.location.assign(`/${slug}/settings/org`)
  else router.go(0)
}

// ── System-wide org list (platform_admin) ──
const allOrgs = ref<any[]>([])
const orgsError = ref<string | null>(null)
// Org list search (name/slug) + client-side paging. loadAllOrgs pulls the whole list, so filtering
// happens on the client.
const orgSearch = ref('')
const orgPage = ref(1)
const orgPageSize = 10
const filteredOrgs = computed(() => {
  const q = orgSearch.value.trim().toLowerCase()
  if (!q) return allOrgs.value
  return allOrgs.value.filter((o) => `${o.name || ''} ${o.slug || ''}`.toLowerCase().includes(q))
})
const orgTotalPages = computed(() => Math.max(1, Math.ceil(filteredOrgs.value.length / orgPageSize)))
const pagedOrgs = computed(() => filteredOrgs.value.slice((orgPage.value - 1) * orgPageSize, orgPage.value * orgPageSize))
watch(orgSearch, () => { orgPage.value = 1 })
watch(orgTotalPages, (tp) => { if (orgPage.value > tp) orgPage.value = tp })
// In the narrow (1-column) layout the "create org" form expands via a toggle. In 2 columns
// (desktop) CSS keeps it always visible.
const showCreate = ref(false)

async function loadAllOrgs() {
  if (!authStore.isPlatformAdmin) return
  try {
    const data = await get<any[]>('/orgs', { silent: true } as any)
    allOrgs.value = Array.isArray(data) ? data : []
  } catch (err: any) {
    // Without platform_admin this is a 403 — degrade quietly to no list.
    allOrgs.value = []
    orgsError.value = err?.statusCode === 403 ? t('views.orgSettings.noListPermission') : null
  }
}

// ── Org archive (soft) / hard delete (cascade) ──
const orgBusyId = ref<string | null>(null)

async function archiveOrg(o: any, archived: boolean) {
  if (orgBusyId.value) return
  orgBusyId.value = o.id
  try {
    await patch(`/orgs/${o.id}/archive`, { archived })
    await loadAllOrgs()
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t(archived ? 'views.orgSettings.archiveFailed' : 'views.orgSettings.restoreFailed') })
  } finally {
    orgBusyId.value = null
  }
}

// Irreversible. Archived orgs only (enforced by the backend). Count preview + slug confirmation +
// progress modal.
const purgeOrg = ref<any>(null)
// Preview keys, one per concept. Only projects that belong to this org and aren't shared with
// another org get purged.
const orgPurgeLabels = computed<Record<string, string>>(() => ({
  projects: t('views.orgSettings.purgeLabels.projects'),
  issues: t('views.orgSettings.purgeLabels.issues'),
  releases: t('views.orgSettings.purgeLabels.releases'),
  attachments: t('views.orgSettings.purgeLabels.attachments'),
  accountsDeleted: t('views.orgSettings.purgeLabels.accountsDeleted'),
}))
function openPurgeOrg(o: any) { purgeOrg.value = o }
function loadOrgPurgePreview() {
  return get<Record<string, number>>(`/orgs/${purgeOrg.value.id}/purge-preview`)
}
async function runOrgPurge(onProgress: (deleted: number, total: number) => void) {
  let cursor: any = null
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const res = await post<{ deleted: number; total: number; done: boolean; cursor: any }>(
      `/orgs/${purgeOrg.value.id}/purge`, cursor ? { cursor } : {},
    )
    onProgress(res.deleted, res.total)
    if (res.done) break
    cursor = res.cursor
  }
}
async function onOrgPurgeDone() {
  const o = purgeOrg.value
  const wasActive = o.id === activeOrgId.value
  await orgStore.fetchMemberships()
  if (wasActive) {
    const next = orgStore.memberships[0]?.orgId || null
    orgStore.setActiveOrgId(next)
    router.go(0)
    return
  }
  await loadAllOrgs()
}

// ── Create a new org ──
const newOrgSlug = ref('')
const newOrgName = ref('')
const newOrgLang = ref<'ko' | 'en'>(locale.value === 'ko' ? 'ko' : 'en') // Org language — defaults to the current UI language (Japanese → English)
const newOrgSeedSample = ref(true)
const creating = ref(false)
const createError = ref<string | null>(null)

async function onCreate() {
  if (creating.value) return
  creating.value = true
  createError.value = null
  try {
    const data = await post<{ id: string; slug: string }>(
      '/orgs',
      { slug: newOrgSlug.value.toLowerCase(), name: newOrgName.value, seedSample: newOrgSeedSample.value, emailLang: newOrgLang.value },
    )
    if (!data?.id) throw new Error(t('views.orgSettings.createFailed'))
    await orgStore.fetchMemberships()
    orgStore.setActiveOrgId(data.id)
    router.push('/')
  } catch (err: unknown) {
    createError.value = err instanceof Error ? err.message : t('views.orgSettings.createFailed')
  } finally {
    creating.value = false
  }
}

// Create-modal ESC/overlay/close — registers in modalStack + confirms when the form has input.
// Resets the form on close.
function closeCreate() {
  showCreate.value = false
  newOrgSlug.value = ''
  newOrgName.value = ''
  newOrgLang.value = 'ko'
  newOrgSeedSample.value = true
  createError.value = null
}
const { requestClose: requestCloseCreate, zIndex: createZ } = useToggleModalDismiss(showCreate, {
  onClose: closeCreate,
  isDirty: () => !!newOrgSlug.value.trim() || !!newOrgName.value.trim(),
})

// ── slug change ──
const checkingSlug = ref(false)
const slugTaken = ref(false)
const slugChecked = ref(false)
let slugCheckTimer: ReturnType<typeof setTimeout> | null = null

function onSlugInput() {
  slugChecked.value = false
  slugTaken.value = false
  if (slugCheckTimer) clearTimeout(slugCheckTimer)
  const v = newSlug.value
  if (!v || v === org.value?.slug) return
  if (!SLUG_RE.test(v)) return
  slugCheckTimer = setTimeout(() => checkSlug(v), 300)
}

async function checkSlug(v: string) {
  if (v !== newSlug.value) return // input changed since we were scheduled, ignore.
  checkingSlug.value = true
  try {
    // 200 means it exists (taken), 404 means free.
    await get(`/orgs/by-slug/${v}`, { silent: true } as any)
    slugTaken.value = true
  } catch (err: any) {
    if (err?.statusCode === 404) slugTaken.value = false
    else slugTaken.value = false // other errors are ambiguous — let it through
  } finally {
    checkingSlug.value = false
    slugChecked.value = true
  }
}

function formatDate(s?: string): string {
  if (!s) return '-'
  try { return new Date(s).toLocaleString() } catch { return s }
}

// Unified role (4 choices) — collapses platformRole (platform_admin) + orgRole (owner/admin/member)
// into a single select.
//  platform: platform admin (can add orgs, includes owner rights) / owner: owner (can change the org
//  details and the slug) / admin: org admin (runs the org, but not its details, slug or env vars) /
//  member: member
const UNIFIED_ROLES = ['platform', 'owner', 'admin', 'member']
function unifiedRoleLabel(r?: string): string {
  return r && UNIFIED_ROLES.includes(r) ? t(`views.orgSettings.roles.${r}`) : (r || '-')
}
// Chip tones — same colors as .role-*.
const ROLE_TONE: Record<string, string> = { platform: 'purple', owner: 'danger', admin: 'info', member: 'success' }
function roleTone(r: string): string { return ROLE_TONE[r] || 'neutral' }

// Bot accounts (agent / temporary device records) — must not read as an ordinary human member row.
function isAgentMember(m: any): boolean {
  return m?.actorType === 'agent' || m?.actorType === 'device' || (typeof m?.userId === 'string' && m.userId.startsWith('DEVICE#'))
}

// The member's current effective role. 'guest' folds into member.
function effectiveRole(m: any): string {
  if (m.platformRole === 'platform_admin') return 'platform'
  if (m.orgRole === 'owner' || m.orgRole === 'admin') return m.orgRole
  return 'member'
}

// Options: only a platform_admin editor can grant/revoke platform. For everyone else a platform
// member is locked (see :disabled below). Owner is likewise reserved for owners — an admin editor
// can only hand out the ranks below their own, matching the API's owner_role_owner_only guard.
function roleOptionsFor(m: any): string[] {
  const opts: string[] = []
  if (authStore.isPlatformAdmin) opts.push('platform')
  if (canEditInfo.value) opts.push('owner')
  opts.push('admin', 'member')
  const eff = effectiveRole(m)
  if (!opts.includes(eff)) opts.unshift(eff)
  return opts
}

// Member search + role filter.
const memberSearch = ref('')
const memberRoleFilter = ref('')
const memberRoleFilterOptions = computed(() => [
  { value: '', label: t('views.orgSettings.allRoles') },
  ...UNIFIED_ROLES.map(r => ({ value: r, label: unifiedRoleLabel(r) })),
])
// People vs bot accounts. Agents hold a membership like anyone else, so without this they are
// mixed into the member list with no way to look at one group alone.
const memberActorFilter = ref<'' | 'human' | 'agent'>('')
const memberActorFilterOptions = computed(() => [
  { value: '', label: t('views.orgSettings.allActorTypes') },
  { value: 'human', label: t('views.userManage.actorType.human') },
  { value: 'agent', label: t('views.userManage.actorType.agent') },
])
// Member status filter: active (default) / archived (withdrawn or removed members). Restore and
// hard delete are available from the archived list.
const memberStatus = ref<'active' | 'withdrawn'>('active')
const memberStatusOptions = computed(() => [
  { value: 'active', label: t('views.orgSettings.memberStatusActive') },
  { value: 'withdrawn', label: t('views.orgSettings.memberStatusWithdrawn') },
])
watch(memberStatus, () => { memberPage.value = 1; loadMembers() })
const memberActionId = ref<string | null>(null)
async function restoreMember(m: any) {
  const orgId = orgStore.activeOrgId
  if (!orgId || memberActionId.value) return
  if (!(await dialog.confirm({ title: t('views.orgSettings.restoreMemberTitle'), message: t('views.orgSettings.restoreMemberConfirm', { name: m.name || m.userId }) }))) return
  memberActionId.value = m.userId
  try { await post(`/orgs/${orgId}/members/${encodeURIComponent(m.userId)}/restore`, {}); await loadMembers() }
  catch (e: any) { await dialog.alert({ message: e?.message || t('views.orgSettings.restoreFailed') }) }
  finally { memberActionId.value = null }
}
async function purgeMember(m: any) {
  const orgId = orgStore.activeOrgId
  if (!orgId || memberActionId.value) return
  if (!(await dialog.confirm({ title: t('views.orgSettings.purgeMemberTitle'), message: t('views.orgSettings.purgeMemberConfirm', { name: m.name || m.userId }), danger: true }))) return
  memberActionId.value = m.userId
  try { await del(`/orgs/${orgId}/members/${encodeURIComponent(m.userId)}/purge`); await loadMembers() }
  catch (e: any) { await dialog.alert({ message: e?.message || t('views.orgSettings.purgeFailed') }) }
  finally { memberActionId.value = null }
}
// Server-side paging: search/role filtering, sorting (role → joinedAt desc) and the page slice all
// happen on the server. members.value is the current page as-is (already filtered and sorted).
const filteredMembers = computed(() => members.value)
const memberPage = ref(1)
const memberPageSize = ref(20)
const memberTotal = ref(0)
const memberTotalPages = ref(1)
const membersInit = ref(false)
const membersLoading = ref(false)
let memberSearchTimer: ReturnType<typeof setTimeout> | null = null
// Search/role filter change → reset to page 1 and refetch (search is debounced).
watch([memberRoleFilter, memberActorFilter], () => { memberPage.value = 1; loadMembers() })
watch(memberSearch, () => {
  if (memberSearchTimer) clearTimeout(memberSearchTimer)
  memberSearchTimer = setTimeout(() => { memberPage.value = 1; loadMembers() }, 300)
})
function goMemberPage(p: number) {
  const np = Math.min(Math.max(1, p), memberTotalPages.value)
  if (np === memberPage.value) return
  memberPage.value = np
  loadMembers()
}

const roleSavingId = ref<string | null>(null)
async function setMemberRole(m: any, target: string) {
  // You can't change your own role (guards against locking yourself out).
  if (m.userId === authStore.currentUser?.userId) return
  const eff = effectiveRole(m)
  if (!target || target === eff) return
  const orgId = orgStore.activeOrgId
  if (!orgId) return
  const uid = encodeURIComponent(m.userId)
  roleSavingId.value = m.userId
  try {
    if (target === 'platform') {
      // Grant platform admin + make them owner of this org (so revoking leaves them as owner).
      await patch(`/auth/users/${uid}/platform-role`, { platformRole: 'platform_admin' })
      await patch(`/orgs/${orgId}/members/${uid}/role`, { orgRole: 'owner' })
    } else {
      // Apply the org role first — if it's rejected (LAST_OWNER etc.) the platform role is left alone.
      await patch(`/orgs/${orgId}/members/${uid}/role`, { orgRole: target })
      if (m.platformRole === 'platform_admin') {
        await patch(`/auth/users/${uid}/platform-role`, { platformRole: 'platform_user' })
      }
    }
    await loadMembers()
    await orgStore.fetchMemberships()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.orgSettings.roleChangeFailed') })
    await loadMembers() // the change may have partially applied → resync from the server
  } finally {
    roleSavingId.value = null
  }
}

// Org outbound mail language — all mail goes out using this language's template.
// Editing the email language and password expiry moved to the org info modal (OrgInfoEditModal);
// this view only displays them read-only.
const EMAIL_LANGS = ['ko', 'en']

async function loadOrg() {
  const orgId = orgStore.activeOrgId
  if (!orgId) { loadError.value = t('views.orgSettings.noActiveOrg'); return }
  try {
    // api() returns only the envelope's data — the response itself is the org object.
    const data = await get<any>(`/orgs/${orgId}`)
    org.value = data || null
    newSlug.value = org.value?.slug || ''
    fillDesktopForm()
    fillDlItems()
    fillEnvForm()
    fillNavForm()
    await loadUsage()
  } catch (err: any) {
    loadError.value = err?.message || t('views.orgSettings.loadFailed')
  }
}

// Usage is readable by the org admin tier only (API ensureOrgAdmin). Hidden for everyone else.
const usageRefreshing = ref(false)
async function loadUsage() {
  const orgId = orgStore.activeOrgId
  if (!orgId || !canManageOrg.value) { usage.value = null; return }
  usageRefreshing.value = true
  try {
    const data = await get<any>(`/orgs/${orgId}/usage`)
    usage.value = data || null
    if (usage.value) animateUsage(usage.value)
  } catch {
    usage.value = null
  } finally {
    usageRefreshing.value = false
  }
}

// Count-up animation — rises from 0 (or the previous value) to the target with easeOutCubic.
const animatedUsage = ref({
  projects: 0, issues: 0, comments: 0, members: 0, documents: 0, attCount: 0, attBytes: 0,
  relations: 0, tags: 0, releases: 0, activity: 0, notifications: 0, audit: 0, teams: 0, triggers: 0, webhooks: 0,
})
let usageRaf = 0
function animateUsage(target: any) {
  cancelAnimationFrame(usageRaf)
  // Both the first load and a refresh count up from 0.
  const from: Record<string, number> = {}
  for (const k of Object.keys(animatedUsage.value)) from[k] = 0
  const to: Record<string, number> = {
    projects: target.projects, issues: target.issues, comments: target.comments,
    members: target.members, documents: target.documents || 0,
    attCount: target.attachments.count, attBytes: target.attachments.bytes,
    relations: target.links || 0, tags: target.tags,
    releases: target.releases, activity: target.activity, notifications: target.notifications, audit: target.audit,
    teams: target.teams, triggers: target.triggers, webhooks: target.webhooks,
  }
  const duration = 700
  const start = performance.now()
  const ease = (t: number) => 1 - Math.pow(1 - t, 3)
  const av = animatedUsage.value as Record<string, number>
  const step = (now: number) => {
    const p = Math.min(1, (now - start) / duration)
    const e = ease(p)
    for (const k of Object.keys(to)) {
      const f = from[k] ?? 0, t = to[k] ?? 0
      av[k] = Math.round(f + (t - f) * e)
    }
    if (p < 1) usageRaf = requestAnimationFrame(step)
  }
  usageRaf = requestAnimationFrame(step)
}

function formatBytes(n: number): string {
  if (!n || n < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n, i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${i ? v.toFixed(1) : v} ${units[i]}`
}

// Below 10,000 use thousands separators, above it use compact notation (1.2만 / 1.2M) — keeping the
// string short lets the font size stay fixed. The exact value is preserved in the title tooltip.
function formatCount(n: number): string {
  if (n < 10000) return n.toLocaleString(locale.value)
  return new Intl.NumberFormat(locale.value, { notation: 'compact', maximumFractionDigits: 1 } as Intl.NumberFormatOptions).format(n)
}

// Usage card entries — relations = sub-issues + related links. value=display (compact),
// title=exact value.
interface UsageBd { label: string; value: string }
interface UsageItem { value: string; label: string; icon?: string; breakdown?: UsageBd[] }
const usageItems = computed<UsageItem[]>(() => {
  const u = animatedUsage.value
  const uv = usage.value
  const fmt = (v: number | undefined) => (v ?? 0).toLocaleString(locale.value)
  const n = (v: number, label: string, icon?: string): UsageItem => ({ value: formatCount(v), label, icon })
  const T = (k: string) => t(`views.orgSettings.${k}`)
  return [
    { value: formatCount(u.projects), label: T('usageProjects'), icon: 'folder', breakdown: [
      { label: T('usageStatuses'), value: fmt(uv?.statuses) },
      { label: T('usageTypes'), value: fmt(uv?.types) },
    ] },
    { value: formatCount(u.issues), label: T('usageIssues'), icon: 'list-checks', breakdown: [
      { label: T('usageSubIssues'), value: fmt(uv?.subIssues) },
    ] },
    n(u.comments, T('usageComments'), 'message'),
    { value: formatCount(u.members), label: T('usageMembers'), icon: 'users', breakdown: [
      { label: T('usageTokens'), value: fmt(uv?.tokens) },
    ] },
    n(u.documents, T('usageDocuments'), 'file-text'),
    n(u.attCount, T('usageAttachments'), 'attach'),
    { value: formatBytes(u.attBytes), label: T('usageStorage'), icon: 'database' },
    n(u.relations, T('usageRelations'), 'link'),
    n(u.tags, T('usageTags'), 'tag'),
    n(u.releases, T('usageReleases'), 'rocket'),
    { value: formatCount(u.activity + u.notifications + u.audit), label: T('usageActivity'), icon: 'activity', breakdown: [
      { label: T('usageActivity'), value: fmt(uv?.activity) },
      { label: T('usageNotifications'), value: fmt(uv?.notifications) },
      { label: T('usageAudit'), value: fmt(uv?.audit) },
    ] },
    { value: formatCount(u.teams), label: T('usageTeams'), icon: 'layout-grid', breakdown: [
      { label: t('auth.roles.master'), value: fmt(uv?.roles?.master) },
      { label: t('auth.roles.leader'), value: fmt(uv?.roles?.leader) },
      { label: t('auth.roles.user'), value: fmt(uv?.roles?.user) },
    ] },
    { value: formatCount(u.triggers + u.webhooks), label: T('usageTriggers'), icon: 'zap', breakdown: [
      { label: T('usageTriggers'), value: fmt(uv?.triggers) },
      { label: T('usageWebhooks'), value: fmt(uv?.webhooks) },
    ] },
  ]
})

async function loadMembers() {
  const orgId = orgStore.activeOrgId
  if (!orgId) return
  membersLoading.value = true
  try {
    const params = new URLSearchParams({ page: String(memberPage.value), pageSize: String(memberPageSize.value) })
    const q = memberSearch.value.trim(); if (q) params.set('keyword', q)
    if (memberRoleFilter.value) params.set('role', memberRoleFilter.value)
    if (memberActorFilter.value) params.set('actorType', memberActorFilter.value)
    if (memberStatus.value === 'withdrawn') params.set('status', 'withdrawn')
    const data = await get<{ items: any[]; total: number; totalPages: number; page: number }>(`/orgs/${orgId}/members?${params.toString()}`)
    members.value = Array.isArray(data?.items) ? data.items : []
    memberTotal.value = data?.total || 0
    memberTotalPages.value = data?.totalPages || 1
    if (memberPage.value > memberTotalPages.value) { memberPage.value = memberTotalPages.value; }
    membersInit.value = true
  } catch {
    // Ignore when the member list endpoint isn't available yet (optional feature).
    members.value = []; memberTotal.value = 0; memberTotalPages.value = 1
  } finally {
    membersLoading.value = false
  }
}

// ── Org activity (audit) log — only events from this org (the server filters by orgId) ──
interface AuditEvent { eventId: string; eventType: string; userId: string; actor?: { name?: string | null }; meta?: any; ip?: string | null; createdAt: string }
const activityItems = ref<AuditEvent[]>([])
const activityLoading = ref(false)
const activityNextCursor = ref<string | null>(null)
async function loadActivity(reset = false) {
  const orgId = orgStore.activeOrgId
  if (!orgId || !canManageOrg.value || activityLoading.value) return
  if (reset) { activityItems.value = []; activityNextCursor.value = null }
  activityLoading.value = true
  try {
    const params = new URLSearchParams({ limit: '30' })
    if (activityNextCursor.value) params.set('cursor', activityNextCursor.value)
    const res = await get<{ items: AuditEvent[]; nextCursor: string | null }>(`/orgs/${orgId}/audit?${params.toString()}`, { silent: true } as any)
    activityItems.value.push(...(res.items || []))
    activityNextCursor.value = res.nextCursor || null
  } catch {
    // Hide the section when unauthorized or the request fails.
  } finally {
    activityLoading.value = false
  }
}

// Activity log CSV — pick a date range (CsvRangeModal) and download.
// The server audit log has no retention expiry (TTL) so records accumulate indefinitely, but a
// single download is capped at CSV_MAX_ROWS. When the cap is hit we tell the user rather than
// silently truncating.
const activityCsvBusy = ref(false)
const csvRangeOpen = ref(false)

async function downloadActivityCsv(range: CsvRange) {
  const orgId = orgStore.activeOrgId
  if (!orgId || activityCsvBusy.value) return
  activityCsvBusy.value = true
  try {
    const { items, truncated } = await collectPagedInRange<AuditEvent>(
      (cursor) => {
        const params = new URLSearchParams({ limit: '200' })
        if (cursor) params.set('cursor', cursor)
        return get<{ items: AuditEvent[]; nextCursor: string | null }>(`/orgs/${orgId}/audit?${params.toString()}`, { silent: true } as any)
      },
      range,
    )
    if (!items.length) {
      await dialog.alert({ message: t('views.orgSettings.csvEmpty') })
      return
    }
    // Names and IP addresses are personal data: record the reason before the file is written, and let a
    // rejection abort the download rather than leaving an untraceable copy on someone's disk.
    await logPiiExport('org_activity_csv', range.reason, items.length, { since: range.since, until: range.until })
    const headers = [t('views.orgSettings.csv.time'), t('views.orgSettings.csv.event'), t('views.orgSettings.csv.actor'), t('views.orgSettings.csv.target'), t('views.orgSettings.csv.ip')]
    const rows = items.map((ev) => [toLocalTimestamp(ev.createdAt), eventLabel(ev.eventType), (ev.actor && ev.actor.name) || ev.userId, (ev.meta && ev.meta.name) || '', ev.ip || ''])
    downloadCsv(`activity-${orgStore.activeSlug || orgId}-${range.suffix}.csv`, headers, rows)
    csvRangeOpen.value = false
    if (truncated) await dialog.alert({ message: t('views.orgSettings.csvTruncated', { max: CSV_MAX_ROWS }) })
  } catch (e: any) {
    // A rejected reason has to be visible — silently doing nothing reads as a broken button.
    await dialog.alert({ message: e?.message || t('privacy.exportFailed') })
  } finally {
    activityCsvBusy.value = false
  }
}

// Activity timeline display helpers — same style as the profile activity log.
function activityRelative(ts: string): string {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000)
  if (diff < 60) return t('time.justNow')
  if (diff < 3600) return t('time.minutesAgo', { n: Math.floor(diff / 60) })
  if (diff < 86400) return t('time.hoursAgo', { n: Math.floor(diff / 3600) })
  if (diff < 604800) return t('time.daysAgo', { n: Math.floor(diff / 86400) })
  return formatDate(ts)
}
function eventLabel(eventType: string): string {
  const key = `views.userProfile.auditLog.${eventType}`
  const label = t(key)
  return label === key ? eventType : label
}
function eventTone(eventType: string): string {
  if (eventType.endsWith('.created') || eventType.endsWith('_create') || eventType === 'user.approved_by_admin') return 'created'
  if (eventType.endsWith('.updated') || eventType.includes('update') || eventType.includes('change')) return 'updated'
  return 'audit'
}
const ACT_ICON = {
  created: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  updated: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  login: '<path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>',
  user: '<path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>',
}
function eventIcon(eventType: string): string {
  if (eventType === 'user.login') return ACT_ICON.login
  const tone = eventTone(eventType)
  if (tone === 'created') return ACT_ICON.created
  if (tone === 'updated') return ACT_ICON.updated
  return ACT_ICON.user
}
// Clicking the relative time toggles it to the absolute timestamp.
const expandedTimes = ref<Set<string>>(new Set())
function toggleTime(id: string) {
  const s = new Set(expandedTimes.value)
  s.has(id) ? s.delete(id) : s.add(id)
  expandedTimes.value = s
}

// Desktop download links. Stored on the org so every member sees the same page; the org admin tier
// (canManageOrg) can change them.
const desktopForm = reactive({ version: '', macUrl: '', winUrl: '', releaseNotesUrl: '' })
const desktopSaving = ref(false)
const desktopMessage = ref<string | null>(null)
const desktopError = ref(false)

function fillDesktopForm() {
  const d = org.value?.desktopApp || {}
  desktopForm.version = d.version || ''
  desktopForm.macUrl = d.macUrl || ''
  desktopForm.winUrl = d.winUrl || ''
  desktopForm.releaseNotesUrl = d.releaseNotesUrl || ''
}

// Holidays feed every member's work-day calendar, so the membership list is refreshed too.
async function onHolidaysUpdated(updated: any) {
  org.value = updated
  await orgStore.fetchMemberships()
}

async function saveDesktopApp() {
  if (!org.value) return
  desktopSaving.value = true
  desktopMessage.value = null
  desktopError.value = false
  try {
    const data = await patch<any>(`/orgs/${org.value.id}`, { desktopApp: { ...desktopForm } })
    if (data) org.value = data
    fillDesktopForm()
    // The sidebar entry reads the membership list, so it has to be refreshed to appear or vanish.
    await orgStore.fetchMemberships()
    desktopMessage.value = t('views.orgSettings.desktop.saved')
  } catch (err: any) {
    desktopError.value = true
    desktopMessage.value = err?.message || t('views.orgSettings.desktop.saveFailed')
  } finally {
    desktopSaving.value = false
  }
}

// Extra downloads-page entries (IST-56). Kept as a local copy of the org record; each add, edit,
// delete or reorder sends the whole array, and a rejected save restores the stored list so the
// screen never shows something the server did not accept.
const DL_MAX_ITEMS = 20
type DlForm = { id: string; type: OrgDownloadItem['type']; title: string; version: string; url: string }
const dlItems = ref<OrgDownloadItem[]>([])
const dlForm = ref<DlForm | null>(null)
const dlSaving = ref(false)
const dlMessage = ref<string | null>(null)
const dlError = ref(false)
const dlTypeOptions = computed(() =>
  DOWNLOAD_ITEM_TYPES.map(type => ({ value: type, label: t(`views.downloads.itemType.${type}`) })),
)

function fillDlItems() {
  dlItems.value = (org.value?.downloadItems || []).map((i: OrgDownloadItem) => ({ ...i }))
}

async function saveDlItems(next: OrgDownloadItem[]) {
  if (!org.value) return false
  dlSaving.value = true
  dlMessage.value = null
  dlError.value = false
  dlItems.value = next
  try {
    const data = await patch<any>(`/orgs/${org.value.id}`, { downloadItems: next })
    if (data) org.value = data
    // The downloads page reads the membership list, so it has to pick up the change.
    await orgStore.fetchMemberships()
    dlMessage.value = t('views.orgSettings.downloadItems.saved')
    return true
  } catch (err: any) {
    dlError.value = true
    dlMessage.value = err?.message || t('views.orgSettings.downloadItems.saveFailed')
    return false
  } finally {
    fillDlItems()
    dlSaving.value = false
  }
}

function openDlForm(item?: OrgDownloadItem) {
  // A new item has no id yet; the server assigns one on save.
  dlForm.value = item
    ? { id: item.id, type: item.type, title: item.title, version: item.version || '', url: item.url }
    : { id: '', type: 'ios', title: '', version: '', url: '' }
}

async function submitDlForm() {
  const form = dlForm.value
  if (!form) return
  const url = form.url.trim()
  // Same rule as the server.
  if (!/^https?:\/\//i.test(url)) {
    dlError.value = true
    dlMessage.value = t('views.orgSettings.downloadItems.invalidUrl')
    return
  }
  const entry: OrgDownloadItem = { id: form.id, type: form.type, title: form.title.trim(), version: form.version.trim() || null, url }
  const idx = form.id ? dlItems.value.findIndex(i => i.id === form.id) : -1
  if (idx < 0 && dlItems.value.length >= DL_MAX_ITEMS) {
    dlError.value = true
    dlMessage.value = t('views.orgSettings.downloadItems.tooMany')
    return
  }
  const next = idx >= 0
    ? dlItems.value.map((i, n) => (n === idx ? entry : i))
    : [...dlItems.value, entry]
  if (await saveDlItems(next)) dlForm.value = null
}

async function removeDlItem(item: OrgDownloadItem) {
  if (!(await dialog.confirm({ message: t('views.orgSettings.downloadItems.deleteConfirm', { title: item.title }) }))) return
  if (dlForm.value?.id === item.id) dlForm.value = null
  await saveDlItems(dlItems.value.filter(i => i.id !== item.id))
}

async function moveDlItem(idx: number, delta: number) {
  const to = idx + delta
  if (to < 0 || to >= dlItems.value.length) return
  const next = [...dlItems.value]
  const [moved] = next.splice(idx, 1)
  next.splice(to, 0, moved!)
  await saveDlItems(next)
}

// Drag to reorder — upper half of a row drops before it, lower half after it.
const dlDragId = ref<string | null>(null)
const dlDrop = ref<{ id: string; pos: 'before' | 'after' } | null>(null)

function onDlDragStart(id: string, e: DragEvent) {
  dlDragId.value = id
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id) }
}

function onDlDragOver(id: string, e: DragEvent) {
  if (!dlDragId.value || dlDragId.value === id) { dlDrop.value = null; return }
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dlDrop.value = { id, pos: e.clientY - rect.top < rect.height / 2 ? 'before' : 'after' }
}

async function onDlDrop(id: string) {
  const dragged = dlDragId.value
  const drop = dlDrop.value
  dlDragId.value = null
  dlDrop.value = null
  if (!dragged || !drop || drop.id !== id || dragged === id) return
  const moved = dlItems.value.find(i => i.id === dragged)
  if (!moved) return
  const next = dlItems.value.filter(i => i.id !== dragged)
  next.splice(next.findIndex(i => i.id === id) + (drop.pos === 'after' ? 1 : 0), 0, moved)
  await saveDlItems(next)
}

// Sidebar menu layout. Stored on the org so every member's sidebar follows it (App.vue reads it
// off the membership). The order covers the built-in menus and the org's own links; a menu the org
// never sees (agents only exists in the desktop app) can still be ordered here — it simply does not
// render for members who lack it.
const NAV_BUILTINS: { key: string; labelKey: string }[] = [
  { key: 'dashboard', labelKey: 'nav.dashboard' },
  { key: 'issues', labelKey: 'nav.issues' },
  { key: 'timeline', labelKey: 'nav.timeline' },
  { key: 'release', labelKey: 'nav.release' },
  { key: 'team', labelKey: 'nav.team' },
  { key: 'docs', labelKey: 'nav.docs' },
  { key: 'agents', labelKey: 'nav.agents' },
  { key: 'crm-dashboard', labelKey: 'nav.crmDashboard' },
]
const navOrder = ref<string[]>([])
const navLinks = ref<OrgNavLink[]>([])
const navFolders = ref<OrgNavFolder[]>([])
const navSaving = ref(false)
const navMessage = ref<string | null>(null)
const navError = ref(false)
const linkForm = ref<OrgNavLink | null>(null)
const folderForm = ref<OrgNavFolder | null>(null)
const linkIsExternal = computed(() => /^https?:\/\//i.test(linkForm.value?.url || ''))

function fillNavForm() {
  const menu = org.value?.navMenu || {}
  navLinks.value = Array.isArray(menu.links) ? menu.links.map((l: OrgNavLink) => ({ ...l })) : []
  const known = [...NAV_BUILTINS.map(b => b.key), ...navLinks.value.map(l => l.id)]
  navFolders.value = (Array.isArray(menu.folders) ? menu.folders : []).map((f: OrgNavFolder) => ({
    ...f,
    children: (f.children || []).filter(c => known.includes(c)),
  }))
  // A menu inside a folder is not a top-level entry, so it is left out of the order.
  const inFolder = new Set(navFolders.value.flatMap(f => f.children || []))
  const top = [...known.filter(k => !inFolder.has(k)), ...navFolders.value.map(f => f.id)]
  const saved = (Array.isArray(menu.order) ? menu.order : []).filter((k: string) => top.includes(k))
  navOrder.value = [...saved, ...top.filter(k => !saved.includes(k))]
}

// One flat list of rows — a folder is followed by the entries nested under it. Flat keeps the drag
// simple: every row is both a drag source and a drop target, and `parentId` says which level it sits at.
interface NavRow { key: string; label: string; icon: string; parentId: string | null; link?: OrgNavLink; folder?: OrgNavFolder }
function navRowFor(key: string, parentId: string | null): NavRow | null {
  const link = navLinks.value.find(l => l.id === key)
  if (link) return { key, label: link.label, icon: link.icon || 'link', parentId, link }
  const builtin = NAV_BUILTINS.find(b => b.key === key)
  return builtin ? { key, label: t(builtin.labelKey), icon: key, parentId } : null
}
const navRows = computed<NavRow[]>(() =>
  navOrder.value.flatMap((key) => {
    const folder = navFolders.value.find(f => f.id === key)
    if (folder) {
      return [
        { key, label: folder.label, icon: folder.icon || 'folder', parentId: null, folder },
        ...(folder.children || []).flatMap(c => { const r = navRowFor(c, folder.id); return r ? [r] : [] }),
      ]
    }
    const row = navRowFor(key, null)
    return row ? [row] : []
  }),
)

function openFolderForm(folder?: OrgNavFolder) {
  folderForm.value = folder
    ? { ...folder }
    : { id: `folder_${Math.random().toString(36).slice(2, 10)}`, label: '', icon: 'folder', children: [] }
}

async function submitFolderForm() {
  const form = folderForm.value
  if (!form) return
  const entry: OrgNavFolder = { ...form, label: form.label.trim(), icon: form.icon || 'folder' }
  const idx = navFolders.value.findIndex(f => f.id === entry.id)
  if (idx >= 0) navFolders.value[idx] = entry
  else {
    navFolders.value = [...navFolders.value, entry]
    navOrder.value = [...navOrder.value, entry.id]
  }
  folderForm.value = null
  await saveNavMenu()
}

// Deleting a folder keeps its menus — they go back to the top level.
async function removeFolder(folder: OrgNavFolder) {
  if (!(await dialog.confirm({ message: t('views.orgSettings.nav.deleteFolderConfirm', { label: folder.label }) }))) return
  navFolders.value = navFolders.value.filter(f => f.id !== folder.id)
  navOrder.value = [...navOrder.value.filter(k => k !== folder.id), ...(folder.children || [])]
  if (folderForm.value?.id === folder.id) folderForm.value = null
  await saveNavMenu()
}

async function saveNavMenu() {
  if (!org.value) return
  navSaving.value = true
  navMessage.value = null
  navError.value = false
  try {
    const data = await patch<any>(`/orgs/${org.value.id}`, {
      navMenu: { order: navOrder.value, links: navLinks.value, folders: navFolders.value },
    })
    if (data) org.value = data
    fillNavForm()
    // The sidebar renders from the membership list, so it has to pick up the new layout.
    await orgStore.fetchMemberships()
    navMessage.value = t('views.orgSettings.nav.saved')
  } catch (err: any) {
    navError.value = true
    navMessage.value = err?.message || t('views.orgSettings.nav.saveFailed')
  } finally {
    navSaving.value = false
  }
}

// Drag and drop. Top/bottom third of a row = sibling before/after at that row's level, middle third
// of a folder row = drop INTO the folder. Folders never nest, so they only accept top-level positions.
const navDragKey = ref<string | null>(null)
const navDrop = ref<{ key: string; pos: 'before' | 'after' | 'inside' } | null>(null)

const onNavDragStart = (row: NavRow, e: DragEvent) => {
  navDragKey.value = row.key
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.key) }
}
const onNavDragEnd = () => { navDragKey.value = null; navDrop.value = null }

const onNavDragOver = (row: NavRow, e: DragEvent) => {
  const key = navDragKey.value
  if (!key || key === row.key) { navDrop.value = null; return }
  const dragged = navRows.value.find(r => r.key === key)
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const y = e.clientY - rect.top
  let pos: 'before' | 'after' | 'inside' = y < rect.height / 3 ? 'before' : y > (rect.height * 2) / 3 ? 'after' : 'inside'
  if (pos === 'inside' && !row.folder) pos = y < rect.height / 2 ? 'before' : 'after'
  // A folder can only live at the top level — dropping one into or beside a nested row is refused.
  if (dragged?.folder && (pos === 'inside' || row.parentId)) { navDrop.value = null; return }
  navDrop.value = { key: row.key, pos }
}

const onNavDrop = async (row: NavRow) => {
  const key = navDragKey.value
  const drop = navDrop.value
  navDragKey.value = null
  navDrop.value = null
  if (!key || !drop || drop.key !== row.key) return

  // Detach from wherever it is now, then splice it back in at the drop position.
  navFolders.value = navFolders.value.map(f => ({ ...f, children: (f.children || []).filter(c => c !== key) }))
  navOrder.value = navOrder.value.filter(k => k !== key)
  if (drop.pos === 'inside' && row.folder) {
    const target = navFolders.value.find(f => f.id === row.folder!.id)
    if (target) target.children = [...(target.children || []), key]
  } else if (row.parentId) {
    const target = navFolders.value.find(f => f.id === row.parentId)
    if (target) {
      const arr = [...(target.children || [])]
      arr.splice(arr.indexOf(row.key) + (drop.pos === 'after' ? 1 : 0), 0, key)
      target.children = arr
    }
  } else {
    const arr = [...navOrder.value]
    arr.splice(arr.indexOf(row.key) + (drop.pos === 'after' ? 1 : 0), 0, key)
    navOrder.value = arr
  }
  await saveNavMenu()
}

function openLinkForm(link?: OrgNavLink) {
  linkForm.value = link
    ? { ...link, newTab: link.newTab !== false }
    : { id: `link_${Math.random().toString(36).slice(2, 10)}`, label: '', url: '', icon: 'link', newTab: true }
}

async function submitLinkForm() {
  const form = linkForm.value
  if (!form) return
  const url = form.url.trim()
  // Same rule as the server: an external address, or an in-app absolute path.
  if (!/^https?:\/\//i.test(url) && !/^\/[^/]/.test(url)) {
    navError.value = true
    navMessage.value = t('views.orgSettings.nav.invalidUrl')
    return
  }
  const entry: OrgNavLink = {
    ...form,
    label: form.label.trim(),
    url,
    icon: form.icon || 'link',
    newTab: /^https?:\/\//i.test(url) ? form.newTab !== false : false,
  }
  const idx = navLinks.value.findIndex(l => l.id === entry.id)
  if (idx >= 0) navLinks.value[idx] = entry
  else {
    navLinks.value = [...navLinks.value, entry]
    navOrder.value = [...navOrder.value, entry.id]
  }
  linkForm.value = null
  await saveNavMenu()
}

async function removeLink(link: OrgNavLink) {
  if (!(await dialog.confirm({ message: t('views.orgSettings.nav.deleteConfirm', { label: link.label }) }))) return
  navLinks.value = navLinks.value.filter(l => l.id !== link.id)
  navOrder.value = navOrder.value.filter(k => k !== link.id)
  navFolders.value = navFolders.value.map(f => ({ ...f, children: (f.children || []).filter(c => c !== link.id) }))
  if (linkForm.value?.id === link.id) linkForm.value = null
  await saveNavMenu()
}

// Org environment variables. Clients read them when they sign in, so a server address is set once
// here instead of in every install. Edited as .env text — one NAME=value per line — because that is
// how these are pasted in and it scales past the handful of rows a field-per-entry form is good for.
// The server stores a map, so blank lines and # comments are dropped rather than round-tripped.
const envText = ref('')
const envSaving = ref(false)
const envMessage = ref<string | null>(null)
const envError = ref(false)

function fillEnvForm() {
  const vars = org.value?.envVars || {}
  envText.value = Object.entries(vars).map(([key, value]) => `${key}=${value ?? ''}`).join('\n')
}

// Returns the parsed map, or reports the first bad line and returns null.
function parseEnvText(): Record<string, string> | null {
  const vars: Record<string, string> = {}
  for (const [i, raw] of envText.value.split('\n').entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) {
      envError.value = true
      envMessage.value = t('views.orgSettings.env.invalidLine', { line: i + 1 })
      return null
    }
    const key = line.slice(0, eq).trim()
    // A duplicate would silently overwrite the earlier line, so say which one instead.
    if (key in vars) {
      envError.value = true
      envMessage.value = t('views.orgSettings.env.duplicateKey', { key })
      return null
    }
    vars[key] = line.slice(eq + 1).trim()
  }
  return vars
}

async function saveEnvVars() {
  if (!org.value) return
  envMessage.value = null
  envError.value = false
  const envVars = parseEnvText()
  if (!envVars) return
  envSaving.value = true
  try {
    // The whole map is replaced, so lines the user deleted disappear server-side too.
    const data = await patch<any>(`/orgs/${org.value.id}`, { envVars })
    if (data) org.value = data
    fillEnvForm()
    // Clients read env vars off the membership list, so it has to pick up the new values.
    await orgStore.fetchMemberships()
    envMessage.value = t('views.orgSettings.env.saved')
  } catch (err: any) {
    envError.value = true
    envMessage.value = err?.message || t('views.orgSettings.env.saveFailed')
  } finally {
    envSaving.value = false
  }
}

async function saveSlug() {
  if (!org.value || newSlug.value === org.value.slug) return
  saving.value = true
  slugMessage.value = null
  slugError.value = false
  try {
    const data = await patch<any>(
      `/orgs/${org.value.id}/slug`,
      { slug: newSlug.value },
    )
    if (data) {
      org.value = data
      slugMessage.value = t('views.orgSettings.slugChanged')
      // Refresh the membership and all-orgs caches.
      await orgStore.fetchMemberships()
      await loadAllOrgs()
    } else {
      slugError.value = true
      slugMessage.value = t('views.orgSettings.slugChangeFailed')
    }
  } catch (err: any) {
    slugError.value = true
    slugMessage.value = err?.message || t('views.orgSettings.slugChangeFailed')
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  // Fetch memberships once more if they're empty (safety net for when the router guard missed it).
  if (orgStore.memberships.length === 0) {
    try { await orgStore.fetchMemberships() } catch { /* ignore */ }
  }
  await Promise.all([loadAllOrgs(), loadOrg()])
  await loadMembers()
  await loadActivity(true)
})
</script>

<style scoped lang="scss">
/* layout (.settings-wrap), .card, .card-title*, .btn*, .field, .btn-spin
   come from the global stylesheet (src/assets/main.scss). Only org-specific
   styles live here. */

.desktop-form {
  display: grid;
  gap: var(--space-3);
  max-width: 560px;
}

.desktop-row {
  display: grid;
  grid-template-columns: 140px 1fr;
  align-items: center;
  gap: var(--space-3);
}

.desktop-label {
  font-size: var(--text-sm);
  color: var(--neutral-600);
}

.desktop-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  /* Aligned with the inputs rather than the labels. */
  grid-column: 1 / -1;
  margin-top: var(--space-1);

  .msg { margin: 0; }
}

@media (max-width: 640px) {
  .desktop-row {
    grid-template-columns: 1fr;
    gap: var(--space-1);
  }
}

/* sidebar menu layout */
.nav-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: 720px;
  margin-bottom: var(--space-3);
}

.nav-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-1);
  min-height: 40px;
  border: 2px solid transparent;
  border-radius: var(--radius-md);
  cursor: grab;
  transition: background .1s, opacity .15s;

  &:hover { background: var(--neutral-25); }
  &:active { cursor: grabbing; }
  &.dragging { opacity: .4; }
  &.drop-before { box-shadow: inset 0 2px 0 var(--primary-500); }
  &.drop-after { box-shadow: inset 0 -2px 0 var(--primary-500); }
  &.drop-inside {
    box-shadow: inset 0 0 0 2px var(--primary-500);
    background: var(--primary-50);
  }
}

.drag-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  color: var(--neutral-300);
  flex-shrink: 0;
  cursor: grab;
}

.nav-row:hover .drag-handle { color: var(--neutral-500); }

.nav-row-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--neutral-600);
}

.nav-row-label {
  font-size: var(--text-sm);
  font-weight: 600;
}

.nav-row-url {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 280px;
}

.nav-row-badge {
  font-size: var(--text-xs);
  color: var(--neutral-400);
}

.nav-row-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-left: auto;
}

/* Download item rows: title on top, type · version · url underneath. The text block takes the
   free width and truncates, so a long URL can no longer squeeze the title into one character per line. */
.dl-item-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}

.dl-item-title,
.dl-item-url {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dl-item-meta {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
}

.dl-item-meta .nav-row-badge { flex-shrink: 0; }

.dl-item-text + .nav-row-actions { flex-shrink: 0; }

.dl-item-url {
  min-width: 0;
  max-width: none;
}

/* A folder and the entries nested under it. */
.nav-row.is-folder .nav-row-label { color: var(--primary-700); }

.nav-child-row { margin-left: var(--space-6); }

.nav-link-form {
  display: grid;
  gap: var(--space-3);
  max-width: 560px;
  padding: var(--space-3);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-3);
}

.nav-field {
  display: grid;
  gap: var(--space-1);
}

.nav-field-label {
  font-size: var(--text-sm);
  color: var(--neutral-600);
}

.nav-icon-grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.nav-icon-opt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-600);
  cursor: pointer;

  &:hover { border-color: var(--neutral-300); }
  &.active {
    border-color: var(--primary-500);
    color: var(--primary-600);
    background: var(--primary-50);
  }
}

.nav-newtab {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-700);
}

.nav-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);

  .msg { margin: 0; }
}

.env-form {
  display: grid;
  gap: var(--space-3);
  max-width: 720px;
}

.env-textarea {
  font-family: var(--font-mono, monospace);
  font-size: var(--text-sm);
  line-height: 1.7;
  /* Long values are read left-to-right; wrapping them would hide where a line really ends. */
  white-space: pre;
  overflow-x: auto;
  resize: vertical;
}

.env-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);

  .msg { margin: 0; }
}

.usage-refresh {
  display: inline-flex;
  align-items: center;
  gap: 4px;

  svg { display: block; flex-shrink: 0; }
}

.usage-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: var(--space-3);
}
.usage-item {
  perspective: 800px;
  height: 84px;
}
.usage-flip {
  position: relative;
  width: 100%;
  height: 100%;
  transform-style: preserve-3d;
  transition: transform 0.5s;
}
.flippable:hover .usage-flip {
  transform: rotateY(180deg);
}
.usage-face {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: var(--space-3);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
}
.usage-front {
  align-items: center;
  gap: 4px;
}
.usage-back {
  transform: rotateY(180deg);
  gap: 5px;
}
.usage-num {
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--neutral-900);
  font-variant-numeric: tabular-nums;
}
.usage-label {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
}
.usage-bd-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  font-size: var(--text-xs);
}
.usage-bd-label {
  color: var(--neutral-500);
  white-space: nowrap;
}
.usage-bd-value {
  color: var(--neutral-900);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* Columns come from .settings-cols/.settings-col (main.scss). */

/* The header holds multi-line text/badges so it needs top alignment — the global rule
   (main.scss) is center */
.card-head { align-items: start; }
/* Create-org modal — a lighter dim than other modals (the global .modal-overlay is overlay-strong) */
.modal-overlay { background: var(--overlay-modal, rgba(0, 0, 0, 0.4)); }
.modal.create-modal {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  width: min(480px, calc(100vw - 32px));
  max-height: calc(100vh - 64px);
  overflow-y: auto;
  padding: var(--space-5);
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-4);

  .card-title { margin: 0; }
}

.org-info-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}
.org-info-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  color: #fff;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 1.25rem;
  flex-shrink: 0;
  overflow: hidden;
  img { width: 100%; height: 100%; object-fit: cover; }
}
.org-info-name { font-size: var(--text-lg); font-weight: 700; color: var(--neutral-900); }

.info-list {
  margin: 0;
  display: grid;
  gap: var(--space-2);
}

.info-row {
  display: grid;
  grid-template-columns: 120px 1fr;
  font-size: var(--text-base);
  color: var(--neutral-700);
  dt { color: var(--neutral-500); font-weight: 500; margin: 0; }
  dd { margin: 0; }
  code {
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    background: var(--neutral-100);
    color: var(--neutral-700);
    padding: 0.1em 0.4em;
    border-radius: var(--radius-sm);
  }
}

.hint { margin: 0 0 var(--space-3); font-size: var(--text-sm); color: var(--neutral-500); }
.invite-hint { font-size: var(--text-xs); color: var(--neutral-500); }

.lang-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
}
.lang-field-icon { color: var(--neutral-500); flex-shrink: 0; }
.lang-select {
  border: none;
  background: none;
  outline: none;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  cursor: pointer;
  padding: 0;
}
/* Create-org form: make the language select full-width like the other inputs (slug/name). */
.form-field .lang-field { width: 100%; box-sizing: border-box; }
.form-field .lang-select { flex: 1; }
.email-lang-hint { display: block; margin-top: 4px; font-size: var(--text-xs); color: var(--neutral-500); }

.invite-cell {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  .btn-mini { flex: 0 0 auto; }
}
.invite-link { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.empty { margin: 0; text-align: left; padding: var(--space-2) 0; }
.members-empty { padding: var(--space-4) 0; }

.activity-foot { margin-top: var(--space-3); }

.csv-btn {
  font-weight: 600;
  color: var(--neutral-600);
  &:hover:not(:disabled) { color: var(--neutral-800); }
}

/* Same timeline style as the profile activity log */
.act-tl { display: flex; flex-direction: column; }
.act-tl-item {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  position: relative;
  & + & { border-top: 1px solid var(--neutral-50); }
  &:not(:last-child)::before {
    content: '';
    position: absolute;
    left: 11px;
    top: 32px;
    bottom: -4px;
    width: 1px;
    background: var(--neutral-100);
  }
}
.act-tl-icon {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--neutral-100);
  color: var(--neutral-500);
  &.created { background: var(--success-light); color: var(--success-base); }
  &.updated { background: var(--primary-50); color: var(--primary-500); }
}
.act-tl-body { flex: 1; min-width: 0; }
.act-tl-top { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.act-tl-label { font-size: var(--text-sm); font-weight: 600; color: var(--neutral-800); }
.act-tl-time { font-size: var(--text-xs); color: var(--neutral-500); flex-shrink: 0; cursor: pointer; }
.act-tl-time:hover { color: var(--neutral-600); text-decoration: underline; }
.act-tl-desc { font-size: var(--text-xs); color: var(--neutral-600); margin-top: 1px; word-break: break-word; }
.act-tl-actor { font-weight: 600; color: var(--neutral-700); }
.act-tl-target { color: var(--neutral-500); }
.act-tl-ip { font-family: var(--font-mono); color: var(--neutral-500); }

.slug-form {
  display: flex;
  gap: var(--space-2);

  .field { flex: 1; }
}

.slug-preview {
  margin: var(--space-3) 0 0;
  padding: var(--space-3);
  background: var(--neutral-25);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);

  .preview-row {
    display: grid;
    grid-template-columns: 70px 1fr;
    align-items: center;
    margin-bottom: var(--space-1);
    &:last-child { margin-bottom: 0; }
  }
  .preview-label { color: var(--neutral-500); font-size: var(--text-xs); }
  code {
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    padding: 0.1em 0.4em;
    border-radius: var(--radius-sm);
    overflow-wrap: anywhere;
  }
  .preview-current {
    background: var(--neutral-100);
    color: var(--neutral-600);
  }
  .preview-new {
    background: var(--success-light);
    color: var(--success-dark);
    font-weight: 500;
  }
  .preview-invalid {
    background: var(--danger-light) !important;
    color: var(--danger-dark) !important;
    text-decoration: line-through;
  }
}

.msg-muted { color: var(--neutral-500) !important; }

.msg {
  margin: var(--space-3) 0 0;
  font-size: var(--text-base);
  &.msg-error { color: var(--danger-dark); }
  &.msg-ok { color: var(--success-dark); }
}

.member-filters {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  align-items: center;
}
.member-search { flex: 1; min-width: 0; }
.org-filters { margin-bottom: var(--space-3); }
.org-search { width: 100%; }
.member-role-filter { width: 140px; flex-shrink: 0; }
/* Restore and hard-delete sat flush against each other — two buttons with very different
   consequences should not read as one control. */
.member-actions { display: flex; gap: var(--space-2); align-items: center; }

/* On narrow screens, when the nowrap columns add up wider than the card, scroll horizontally
   inside this wrapper instead of the page */
.members-table-wrap { width: 100%; overflow-x: auto; }

.members-table {
  width: 100%;
  min-width: 480px;
  border-collapse: collapse;
  font-size: var(--text-base);
  th, td { text-align: left; padding: var(--space-2) var(--space-3); border-bottom: 1px solid var(--neutral-100); }
  th { font-weight: 600; color: var(--neutral-500); font-size: var(--text-xs); }
  td { color: var(--neutral-800); }
  /* Keep the name and role columns on one line */
  td:nth-child(1), td:nth-child(3) { white-space: nowrap; }
  /* Smaller type for the joined-at column */
  td:nth-child(4) { font-size: var(--text-xs); color: var(--neutral-500); white-space: nowrap; }
}

.role {
  display: inline-block;
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-600);
  &.role-platform { background: var(--purple-light); color: var(--purple-dark); }
  &.role-owner { background: var(--danger-light); color: var(--danger-dark); }
  &.role-admin { background: var(--info-light); color: var(--info-dark); }
  &.role-member { background: var(--success-light); color: var(--success-dark); }
  &.role-guest { background: var(--neutral-100); color: var(--neutral-600); }
  /* Bot account marker — sits next to the name, not in the role chip. */
  &.role-agent { background: var(--info-light); color: var(--info-dark); }
}

.role-select {
  font-size: var(--text-xs);
  padding: 2px 6px;
  border: 1px solid var(--neutral-200, var(--border-color));
  border-radius: var(--radius-md, 6px);
  background: var(--surface, #fff);
  color: var(--neutral-800);
  cursor: pointer;
  &:disabled { opacity: 0.6; cursor: default; }
}

/* ── All orgs list ── */
.org-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--space-2); }

.org-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-2) var(--space-3);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-lg);
  transition: background .1s, border-color .1s;

  &:hover { border-color: var(--neutral-300); }
  &.active { border-color: var(--primary-400); background: var(--primary-50); }
  &.is-archived { opacity: 0.6; }

  &__select {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    text-align: left;
    color: var(--neutral-900);
    font: inherit;
  }
  &__avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    border-radius: 50%;
    color: #fff;
    font-family: var(--font-display);
    font-weight: 700;
    flex-shrink: 0;
    overflow: hidden;
    img { width: 100%; height: 100%; object-fit: cover; }
  }
  &__text { display: flex; flex-direction: column; flex: 1; min-width: 0; }
  &__name { font-weight: 500; font-size: var(--text-sm); color: var(--neutral-900); display: inline-flex; align-items: center; gap: 6px; }
  &__meta {
    font-size: var(--text-xs);
    color: var(--neutral-500);
    code { font-family: var(--font-mono); }
  }
  &__current {
    font-size: var(--text-xxs);
    font-weight: 600;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: var(--primary-50);
    color: var(--primary-700);
  }
  &__badge {
    font-size: var(--text-xxs);
    font-weight: 600;
    padding: 1px 6px;
    border-radius: var(--radius-full);
    background: var(--neutral-100);
    color: var(--neutral-500);
  }
  &__actions { display: flex; gap: var(--space-1); flex-shrink: 0; }
}

.mini-icon { width: 12px; height: 12px; flex-shrink: 0; }

/* The base box comes from the uno shortcut `btn-mini`. Only tone variants live here. */
.btn-mini.danger {
  border-color: var(--danger-base);
  color: var(--danger-dark);

  &:hover:not(:disabled) { background: var(--danger-base); color: #fff; }
}

/* ── Create-org form (same layout as the profile settings form) ── */
.org-form { display: flex; flex-direction: column; gap: var(--space-3); }

.form-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);

  label { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-600); }

  // Checkbox label: center the box and its text on one line.
  label.seed-check {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: var(--space-2);
    cursor: pointer;

    input { margin: 0; flex: 0 0 auto; }
  }
}

.form-help { font-size: var(--text-xs); color: var(--neutral-500); }

.form-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  margin: var(--space-1) calc(var(--space-5) * -1) calc(var(--space-5) * -1);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);

  .msg { margin: 0; }
}

.usage-icon { width: 13px; height: 13px; color: var(--primary-500); flex-shrink: 0; }
</style>
