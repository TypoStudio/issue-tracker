<template>
  <div class="triggers-wrap">
    <!-- Personal and organisation triggers are two different things sharing one screen: one runs a
         prompt on the owner's own machine, the other posts to a channel the whole team watches.
         The organisation tab is not merely disabled for non-masters — it is not rendered, because
         the route itself is now open to everyone. -->
    <nav v-if="canSeeOrgTab" class="trg-tabs" role="tablist">
      <button
        type="button"
        class="trg-tab"
        :class="{ on: tab === 'me' }"
        role="tab"
        :aria-selected="tab === 'me'"
        @click="tab = 'me'"
      >{{ t("views.personalTriggers.tabMine") }}</button>
      <button
        type="button"
        class="trg-tab"
        :class="{ on: tab === 'org' }"
        role="tab"
        :aria-selected="tab === 'org'"
        @click="tab = 'org'"
      >{{ t("views.personalTriggers.tabOrg") }}</button>
    </nav>

    <PersonalTriggerPanel v-if="tab === 'me'" />

    <template v-else>
    <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('triggers') }">
      <header class="card-head sec-head">
        <h2 class="card-title sec-toggle" @click="toggleSec('triggers')"><svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('zap')"></svg> {{ t("pages.triggers.title") }} <span class="card-count">{{ filteredTriggers.length }}</span><svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <div class="head-actions">
          <ProjectPicker
            v-model="projectFilter"
            :projects="projects"
            all-option
            :all-label="t('views.triggers.filterAllProjects')"
          />
          <div class="preset-dd" @click.stop>
            <button type="button" class="btn btn-outline preset-dd-btn" @click="presetOpen = !presetOpen">
              {{ t("views.triggers.presetsLabel") }}
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <div v-if="presetOpen" class="preset-dd-menu">
              <button v-for="p in PRESETS" :key="p.id" type="button" class="preset-item" @click="applyPreset(p)">
                <strong>{{ t(p.nameKey) }}</strong>
                <span class="preset-desc">{{ t(p.descKey) }}</span>
              </button>
            </div>
          </div>
          <button class="btn btn-primary" type="button" @click="openCreate">
            + {{ t("views.triggers.newTrigger") }}
          </button>
        </div>
      </header>
      <p class="card-desc">{{ t("pages.triggers.subtitle") }}</p>

      <LoadingInline v-if="loading" block :label="t('views.triggers.loading')" />

      <div v-else-if="!triggers.length" class="ui-empty empty">
        {{ t("views.triggers.empty") }}
      </div>

      <div v-else-if="!filteredTriggers.length" class="ui-empty empty">
        {{ t("views.triggers.emptyFiltered") }}
      </div>

      <ul v-else class="trigger-list">
        <li v-for="tr in filteredTriggers" :key="tr.id" class="trigger-row">
          <div class="trigger-row-main">
            <strong class="trigger-name">{{ tr.name }}</strong>
            <span class="chip kind" :class="tr.delivery.kind === 'email' ? 'kind-email' : 'kind-webhook'">
              {{ tr.delivery.kind === "email" ? t("views.triggers.kindEmail") : t("views.triggers.kindWebhook") }}
            </span>
            <template v-if="tr.delivery.kind === 'email'">
              <span class="chip url" :title="(tr.delivery.email?.to || []).join(', ')">
                {{ recipientsLabel(tr) }}
              </span>
            </template>
            <template v-else>
              <span class="chip url" :title="tr.delivery.url">
                {{ formatUrl(tr.delivery.url) }}
              </span>
              <span class="chip format">{{ tr.delivery.format }}</span>
            </template>
          </div>
          <div class="trigger-row-meta">
            <span class="meta-label">{{ t("views.triggers.projects") }}:</span>
            <span v-if="!tr.projectIds.length" class="chip all">
              {{ t("views.triggers.allProjects") }}
            </span>
            <span v-for="pid in tr.projectIds" :key="pid" class="chip pid">{{ projectLabel(pid) }}</span>
          </div>
          <div class="trigger-row-meta">
            <span class="meta-label">{{ t("views.triggers.events") }}:</span>
            <span v-for="ev in tr.events" :key="ev" class="chip ev" :class="eventToneClass(ev)" :title="ev">{{ eventLabel(ev) }}</span>
          </div>
          <div class="trigger-row-meta last-status">
            <span class="meta-label">{{ t("views.triggers.lastStatus") }}:</span>
            <span class="chip" :class="lastStatusClass(tr)">
              {{ tr.lastStatus || "—" }}
            </span>
            <span v-if="tr.lastDeliveryAt" class="ts">{{ formatTs(tr.lastDeliveryAt) }}</span>
          </div>
          <div class="trigger-row-actions">
            <label class="row-enable foot-enable" :title="tr.enabled ? t('views.triggers.enabled') : t('views.triggers.disabled')">
              <input type="checkbox" :checked="tr.enabled" :disabled="busyEnable === tr.id" @change="toggleEnabled(tr)" />
              <span class="foot-enable-track"></span>
            </label>
            <button class="btn-action act-test" @click="testFire(tr)" :disabled="busyTest === tr.id">
              <span v-if="busyTest === tr.id" class="btn-spin"></span>
              <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('send')"></svg>
              <span class="act-label">{{ t("views.triggers.testFire") }}</span>
            </button>
            <button class="btn-action act-history" @click="openDeliveries(tr)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('history')"></svg>
              <span class="act-label">{{ t("views.triggers.deliveries") }}</span>
            </button>
            <button class="btn-action act-edit icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="openEdit(tr)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
            </button>
            <button class="btn-action act-delete danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="busyDelete === tr.id" @click="removeTrigger(tr)">
              <span v-if="busyDelete === tr.id" class="btn-spin"></span>
              <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- create/edit modal -->
    <div v-if="formOpen" class="modal-overlay" :style="{ zIndex: formZ }" @click.self="requestCloseForm()">
      <form class="modal" @submit.prevent="saveTrigger">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">
            {{ form.id ? t("views.triggers.editTitle") : t("views.triggers.createTitle") }}
          </h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseForm()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>

        <div class="modal-body">
        <div class="field-row">
          <label class="field-label">{{ t("views.triggers.fieldName") }}<span class="required-mark" aria-hidden="true">*</span></label>
          <input v-model="form.name" required class="field" :placeholder="t('views.triggers.namePlaceholder')" />
        </div>

        <div class="field-row">
          <label class="field-label">
            {{ t("views.triggers.fieldProjects") }}
            <span class="hint">{{ t("views.triggers.projectsHint") }}</span>
          </label>
          <div class="multibox">
            <div class="multibox-chips">
              <label class="multi-chip multibox-all" :class="{ active: form.projectIds.length === 0 }">
                <input ref="allProjectsInputRef" type="checkbox" v-model="allProjectsSelected" />
                {{ t("views.triggers.allProjects") }}
              </label>
              <label v-for="proj in projects" :key="proj.id" class="multi-chip" :class="{ active: form.projectIds.includes(proj.id) }">
                <input type="checkbox" :checked="form.projectIds.includes(proj.id)" @change="toggleProject(proj.id)" />
                <span class="multi-dot" :style="{ background: proj.color }"></span>
                {{ proj.name }}
              </label>
            </div>
          </div>
        </div>

        <div class="field-row">
          <label class="field-label">{{ t("views.triggers.fieldEvents") }}</label>
          <div class="multibox event-cols">
            <div v-for="group in eventGroups" :key="group.ns" class="event-col">
              <div class="event-col-head">{{ group.title }}</div>
              <label v-for="ev in group.events" :key="ev" class="multi-chip event-row" :class="[eventToneClass(ev), { active: form.events.includes(ev) }]" :title="ev">
                <input type="checkbox" :checked="form.events.includes(ev)" @change="toggleEvent(ev)" />
                {{ eventLabel(ev) }}
              </label>
            </div>
          </div>
        </div>

        <div class="field-row">
          <label class="field-label">{{ t("views.triggers.fieldKind") }}</label>
          <div class="multibox-chips">
            <label class="multi-chip" :class="{ active: !isEmail }">
              <input type="radio" value="webhook" v-model="form.delivery.kind" />
              {{ t("views.triggers.kindWebhook") }}
            </label>
            <label v-if="!isStandalone" class="multi-chip" :class="{ active: isEmail }">
              <input type="radio" value="email" v-model="form.delivery.kind" />
              {{ t("views.triggers.kindEmail") }}
            </label>
          </div>
        </div>

        <template v-if="!isEmail">
        <div class="field-row">
          <label class="field-label">{{ t("views.triggers.fieldUrl") }}<span class="required-mark" aria-hidden="true">*</span></label>
          <input v-model="form.delivery.url" type="url" required class="field" placeholder="https://example.com/hook" />
        </div>

        <div class="field-row">
          <div class="format-label-row">
            <label class="field-label">{{ t("views.triggers.secretRevealedTitle") }}</label>
            <button type="button" class="format-info-btn" :title="t('views.triggers.hmacGuide.openTitle')" @click.stop="toggleHmacGuide">{{ t("views.triggers.hmacGuide.badge") }}</button>
          </div>
          <p class="field-desc">{{ t("views.triggers.secretRevealedDesc") }}</p>
          <div class="secret-reveal-row">
            <code class="secret-reveal-value">
              <span v-if="secretLoading" class="btn-spin"></span>
              <template v-else>{{ revealedSecret || t("views.triggers.secretPendingCreate") }}</template>
            </code>
            <button v-if="revealedSecret" type="button" class="btn-secret-copy" @click="copyRevealedSecret">{{ secretCopyDone ? t("views.triggers.secretCopied") : t("views.triggers.secretCopy") }}</button>
          </div>
        </div>

        <div class="field-row format-field">
          <div class="format-label-row">
            <label class="field-label">{{ t("views.triggers.fieldFormat") }}</label>
            <button type="button" class="format-info-btn" :title="t('views.triggers.formatGuide.openTitle')" @click.stop="toggleFormatGuide">JSON</button>
          </div>
          <select v-model="form.delivery.format" class="field">
            <option v-for="fmt in supportedFormats" :key="fmt" :value="fmt">{{ fmt }}</option>
          </select>
        </div>

        <div class="field-row">
          <label class="field-label">
            {{ t("views.triggers.fieldHeaders") }}
            <span class="hint">{{ t("views.triggers.headersHint") }}</span>
          </label>
          <textarea v-model="headersText" class="field field-mono" rows="3" :placeholder="t('views.triggers.headersPlaceholder')"></textarea>
          <p v-if="headersError" class="error-text">{{ headersError }}</p>
        </div>

        <div v-if="form.delivery.format === 'chatto'" class="field-row">
          <label class="field-label">
            {{ t("views.triggers.fieldRoomId") }}<span class="required-mark" aria-hidden="true">*</span>
            <span class="hint">{{ t("views.triggers.roomIdHint") }}</span>
          </label>
          <input v-model="form.delivery.roomId" type="text" class="field" placeholder="room_..." />
        </div>

        <div v-if="form.delivery.format === 'custom'" class="field-row">
          <label class="field-label">
            {{ t("views.triggers.fieldTemplate") }}
            <span class="hint">{{ t("views.triggers.templateHint") }}</span>
          </label>
          <textarea v-model="form.delivery.template" class="field field-mono" rows="5"></textarea>
        </div>
        </template>

        <template v-else>
        <div class="field-row two-col">
          <div>
            <label class="field-label">
              {{ t("views.triggers.fieldEmailTo") }}<span class="required-mark" aria-hidden="true">*</span>
              <span class="hint">{{ t("views.triggers.emailListHint") }}</span>
            </label>
            <input v-model="emailToText" class="field" placeholder="ops@example.com, qa@example.com" />
          </div>
          <div>
            <label class="field-label">
              {{ t("views.triggers.fieldEmailCc") }}
              <span class="hint">{{ t("views.triggers.emailListHint") }}</span>
            </label>
            <input v-model="emailCcText" class="field" placeholder="lead@example.com" />
          </div>
        </div>

        <div class="field-row">
          <label class="field-label">
            {{ t("views.triggers.fieldEmailFrom") }}
            <span class="hint">{{ t("views.triggers.emailFromHint") }}</span>
          </label>
          <input v-model="form.delivery.email.from" class="field" placeholder="no-reply@example.com" />
        </div>

        <div class="field-row">
          <div class="format-label-row">
            <label class="field-label">
              {{ t("views.triggers.fieldEmailSubject") }}
              <span class="hint">{{ t("views.triggers.emailTemplateHint") }}</span>
            </label>
            <button type="button" class="format-info-btn" :title="t('views.triggers.emailVarGuide.openTitle')" @click.stop="toggleEmailVarGuide">{{ t("views.triggers.emailVarGuide.badge") }}</button>
          </div>
          <input v-model="form.delivery.email.subject" class="field" :placeholder="emailDefaults.subject" />
        </div>

        <div class="field-row">
          <label class="field-label">{{ t("views.triggers.fieldEmailBodyFormat") }}</label>
          <select v-model="form.delivery.email.bodyFormat" class="field">
            <option value="html">{{ t("views.triggers.bodyFormatHtml") }}</option>
            <option value="text">{{ t("views.triggers.bodyFormatText") }}</option>
          </select>
        </div>

        <div class="field-row">
          <label class="field-label">
            {{ t("views.triggers.fieldEmailBody") }}
            <span class="hint">{{ t("views.triggers.emailBodyHint") }}</span>
          </label>
          <textarea v-model="form.delivery.email.body" class="field field-mono" rows="8" :placeholder="emailBodyPlaceholder"></textarea>
        </div>
        </template>

        <div class="field-row">
          <div class="format-label-row">
            <label class="field-label">
              {{ t("views.triggers.fieldFilter") }}
              <span class="hint">{{ t("views.triggers.filterHint") }}</span>
            </label>
            <div class="filter-mode">
              <button type="button" class="fm-tab" :class="{ active: filterMode === 'simple' }" @click="setFilterMode('simple')">{{ t("views.triggers.filterModeSimple") }}</button>
              <button type="button" class="fm-tab" :class="{ active: filterMode === 'advanced' }" @click="setFilterMode('advanced')">{{ t("views.triggers.filterModeAdvanced") }}</button>
              <button v-if="filterMode === 'advanced'" type="button" class="format-info-btn" :title="t('views.triggers.filterGuide.openTitle')" @click.stop="toggleFilterGuide">DSL</button>
            </div>
          </div>

          <template v-if="filterMode === 'simple'">
            <p class="field-desc">{{ t("views.triggers.filterSimpleDesc") }}</p>
            <div class="filter-groups">
              <div v-for="group in simpleFilterGroups" :key="group.key" class="filter-group">
                <div class="filter-group-head">{{ group.label }}</div>
                <div class="multibox-chips">
                  <label v-for="opt in group.options" :key="opt.value" class="multi-chip" :class="{ active: simpleFilter[group.key].includes(opt.value) }">
                    <input type="checkbox" :checked="simpleFilter[group.key].includes(opt.value)" @change="toggleSimpleFilter(group.key, opt.value)" />
                    {{ opt.label }}
                  </label>
                </div>
              </div>
            </div>
          </template>

          <template v-else>
            <textarea v-model="filterText" class="field field-mono" rows="4" placeholder="{}"></textarea>
            <p v-if="filterError" class="error-text">{{ filterError }}</p>
          </template>
        </div>

        </div>

        <footer class="modal-foot">
          <label class="foot-enable">
            <input type="checkbox" v-model="form.enabled" />
            <span class="foot-enable-track"></span>
            <span>{{ t("views.triggers.enable") }}</span>
          </label>
          <button type="button" class="btn btn-text" @click="requestCloseForm()">{{ t("common.cancel") }}</button>
          <button type="submit" class="btn btn-primary" :disabled="saving">
            <span v-if="saving" class="btn-spin"></span>
            {{ form.id ? t("common.save") : t("common.create") }}
          </button>
        </footer>
      </form>
    </div>

    <!-- delivery history modal -->
    <div v-if="deliveryModal" class="modal-overlay" :style="{ zIndex: deliveryZ }" @click.self="requestCloseDelivery()">
      <div class="modal modal-deliveries">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">
            {{ t("views.triggers.deliveriesTitle") }}
            <span class="modal-subtitle">{{ deliveryModal.name }}</span>
          </h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseDelivery()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>
        <div class="modal-body">
        <LoadingInline v-if="deliveryLoading" block :label="t('views.triggers.deliveriesLoading')" />
        <div v-else-if="!deliveryItems.length" class="ui-empty empty">{{ t("views.triggers.deliveriesEmpty") }}</div>
        <div v-else class="del-table-wrap">
          <table class="del-table">
            <thead>
              <tr>
                <th>{{ t("views.triggers.deliveryCol.time") }}</th>
                <th>{{ t("views.triggers.deliveryCol.event") }}</th>
                <th>{{ t("views.triggers.deliveryCol.subject") }}</th>
                <th>{{ t("views.triggers.deliveryCol.project") }}</th>
                <th>{{ t("views.triggers.deliveryCol.status") }}</th>
                <th>{{ t("views.triggers.deliveryCol.attempts") }}</th>
                <th>{{ t("views.triggers.deliveryCol.response") }}</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="d in deliveryItems" :key="d.id">
                <tr :class="{ 'has-detail': expandedDelivery === d.id }">
                  <td class="ts" :data-label="t('views.triggers.deliveryCol.time')">{{ formatTs(d.ts) }}</td>
                  <td class="ev" :data-label="t('views.triggers.deliveryCol.event')">
                    <span class="chip ev" :class="eventToneClass(d.eventType)" :title="d.eventType || ''">{{ eventLabel(d.eventType) }}</span>
                  </td>
                  <td class="subj" :data-label="t('views.triggers.deliveryCol.subject')">
                    <a v-if="d.subjectCode && issueHref(d)" :href="issueHref(d)" target="_blank" rel="noopener" class="subj-code">{{ d.subjectCode }}</a>
                    <span v-else-if="d.subjectCode" class="subj-code plain">{{ d.subjectCode }}</span>
                    <span v-if="d.subjectTitle" class="subj-title" :title="d.subjectTitle">{{ d.subjectTitle }}</span>
                    <span v-if="!d.subjectCode && !d.subjectTitle" class="text-muted">—</span>
                  </td>
                  <td :data-label="t('views.triggers.deliveryCol.project')">
                    <span v-if="d.projectId" class="proj-chip">
                      <span class="proj-dot" :style="{ background: projectColorOf(d.projectId) }"></span>
                      {{ projectNameOf(d.projectId) }}
                    </span>
                    <span v-else class="text-muted">—</span>
                  </td>
                  <td :data-label="t('views.triggers.deliveryCol.status')"><span class="chip" :class="deliveryStatusClass(d)">{{ d.statusCode || d.status }}</span></td>
                  <td class="num" :data-label="t('views.triggers.deliveryCol.attempts')">{{ d.attempts }}</td>
                  <td class="resp" :data-label="t('views.triggers.deliveryCol.response')">
                    <button v-if="d.error || d.responseSnippet" type="button" class="resp-toggle" :class="{ open: expandedDelivery === d.id }" @click="toggleDelivery(d.id)" :title="t('views.triggers.deliveryToggle')">
                      <span class="resp-preview">{{ d.error || truncate(d.responseSnippet, 60) }}</span>
                      <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
                    </button>
                    <span v-else class="text-muted">—</span>
                  </td>
                </tr>
                <tr v-if="expandedDelivery === d.id" class="detail-row">
                  <td colspan="7">
                    <div class="resp-card">
                      <div class="resp-card-head">
                        <span class="resp-card-label">{{ t('views.triggers.deliveryCol.response') }}</span>
                        <span v-if="d.statusCode" class="chip" :class="deliveryStatusClass(d)">HTTP {{ d.statusCode }}</span>
                      </div>
                      <pre class="resp-detail">{{ prettyResponse(d) }}</pre>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        </div>
        <footer class="modal-foot">
          <button type="button" class="btn btn-outline" @click="reloadDeliveries" :disabled="deliveryLoading">
            <span v-if="deliveryLoading" class="btn-spin"></span>{{ t("common.refresh") }}
          </button>
          <button type="button" class="btn btn-primary" @click="closeDeliveryModal">{{ t("common.close") }}</button>
        </footer>
      </div>
    </div>

    <!-- output format guide popup (avoids modal overflow effect) -->
    <Teleport to="body">
      <div v-if="formatGuideOpen" class="format-guide-pop" @click.stop>
        <header class="fg-head" v-drag-handle>
          <strong>{{ t("views.triggers.formatGuide.title") }}</strong>
          <button type="button" class="fg-close" @click="formatGuideOpen = false">×</button>
        </header>
        <div class="fg-body">
          <p class="fg-intro">{{ t("views.triggers.formatGuide.intro") }}</p>
          <div v-for="(ex, fmt) in formatExamples" :key="fmt" class="fg-item">
            <div class="fg-item-head">
              <code class="fg-fmt">{{ fmt }}</code>
              <span class="fg-desc">{{ ex.desc }}</span>
              <button type="button" class="fg-copy" :title="t('views.triggers.formatGuide.copy')" @click="copyFormatExample(String(fmt), ex.code)">{{ copiedFormat === fmt ? t("views.triggers.formatGuide.copied") : t("views.triggers.formatGuide.copy") }}</button>
            </div>
            <pre class="fg-code"><code>{{ ex.code }}</code></pre>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- filter DSL guide popup -->
    <Teleport to="body">
      <div v-if="filterGuideOpen" class="format-guide-pop" @click.stop>
        <header class="fg-head" v-drag-handle>
          <strong>{{ t("views.triggers.filterGuide.title") }}</strong>
          <button type="button" class="fg-close" @click="filterGuideOpen = false">×</button>
        </header>
        <div class="fg-body">
          <p class="fg-intro">{{ t("views.triggers.filterGuide.intro") }}</p>
          <div class="fg-item">
            <div class="fg-item-head">
              <span class="fg-fmt">{{ t("views.triggers.filterGuide.composers") }}</span>
            </div>
            <ul class="fg-list">
              <li><code>all</code> — {{ t("views.triggers.filterGuide.allDesc") }}</li>
              <li><code>any</code> — {{ t("views.triggers.filterGuide.anyDesc") }}</li>
              <li><code>none</code> — {{ t("views.triggers.filterGuide.noneDesc") }}</li>
              <li>{{ t("views.triggers.filterGuide.kvDesc") }}</li>
            </ul>
          </div>
          <div class="fg-item">
            <div class="fg-item-head">
              <span class="fg-fmt">{{ t("views.triggers.filterGuide.operators") }}</span>
            </div>
            <pre class="fg-code"><code>$eq  $ne  $in  $nin
$prefix  $suffix  $regex
$gt  $gte  $lt  $lte
$exists  $contains</code></pre>
          </div>
          <div v-for="(ex, key) in filterExamples" :key="key" class="fg-item">
            <div class="fg-item-head">
              <span class="fg-desc">{{ ex.desc }}</span>
              <button type="button" class="fg-copy" :title="t('views.triggers.formatGuide.copy')" @click="copyFormatExample(String(key), ex.code)">{{ copiedFormat === key ? t("views.triggers.formatGuide.copied") : t("views.triggers.formatGuide.copy") }}</button>
            </div>
            <pre class="fg-code"><code>{{ ex.code }}</code></pre>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- email template variable guide popup -->
    <Teleport to="body">
      <div v-if="emailVarGuideOpen" class="format-guide-pop" @click.stop>
        <header class="fg-head" v-drag-handle>
          <strong>{{ t("views.triggers.emailVarGuide.title") }}</strong>
          <button type="button" class="fg-close" @click="emailVarGuideOpen = false">×</button>
        </header>
        <div class="fg-body">
          <p class="fg-intro">{{ t("views.triggers.emailVarGuide.intro") }}</p>
          <div class="fg-item">
            <ul class="fg-list">
              <li v-for="v in EMAIL_VARS" :key="v"><code>{{ varTag(v) }}</code> — {{ t(`views.triggers.emailVarGuide.vars.${v}`) }}</li>
            </ul>
          </div>
          <div class="fg-item">
            <div class="fg-item-head">
              <span class="fg-desc">{{ t("views.triggers.emailVarGuide.defaultBody") }}</span>
              <button type="button" class="fg-copy" :title="t('views.triggers.formatGuide.copy')" @click="copyFormatExample('email-default', emailBodyPlaceholder)">{{ copiedFormat === "email-default" ? t("views.triggers.formatGuide.copied") : t("views.triggers.formatGuide.copy") }}</button>
            </div>
            <pre class="fg-code"><code>{{ emailBodyPlaceholder }}</code></pre>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- HMAC signature verification sample popup -->
    <Teleport to="body">
      <div v-if="hmacGuideOpen" class="format-guide-pop" @click.stop>
        <header class="fg-head" v-drag-handle>
          <strong>{{ t("views.triggers.hmacGuide.title") }}</strong>
          <button type="button" class="fg-close" @click="hmacGuideOpen = false">×</button>
        </header>
        <div class="fg-body">
          <p class="fg-intro">{{ t("views.triggers.hmacGuide.intro") }}</p>
          <div v-for="(ex, key) in hmacExamples" :key="key" class="fg-item">
            <div class="fg-item-head">
              <span class="fg-fmt">{{ key }}</span>
              <span class="fg-desc">{{ ex.desc }}</span>
              <button type="button" class="fg-copy" :title="t('views.triggers.formatGuide.copy')" @click="copyFormatExample(String(key), ex.code)">{{ copiedFormat === key ? t("views.triggers.formatGuide.copied") : t("views.triggers.formatGuide.copy") }}</button>
            </div>
            <pre class="fg-code"><code>{{ ex.code }}</code></pre>
          </div>
        </div>
      </div>
    </Teleport>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { isStandalone } from "@/utils/standalone";
import { useToggleModalDismiss } from "@/composables/useModalDismiss";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { get, post, patch, del } from "@/api/client";
import { useIssueStore } from "@/stores/issueStore";
import { useDialog } from "@/stores/dialogStore";
import LoadingInline from "@/components/LoadingInline.vue";
import ProjectPicker from "@/components/ProjectPicker.vue";
import PersonalTriggerPanel from "@/components/PersonalTriggerPanel.vue";
import { useAuthStore } from "@/stores/authStore";
import { actionIcon } from "@/utils/uiIcons";
import { priorityLabelMap, statusLabelMap, typeLabelMap } from "@/utils/issue";
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('trigger-settings-collapsed')

const { t } = useI18n();
const router = useRouter();
const issueStore = useIssueStore();
const dialog = useDialog();
const authStore = useAuthStore();

// Everyone reaches this screen now; only a master sees the organisation side of it.
const canSeeOrgTab = computed(() => authStore.isAdmin);
const tab = ref<"me" | "org">("me");

type EmailDelivery = {
  to: string[];
  cc: string[];
  from: string;
  subject: string;
  bodyFormat: "html" | "text";
  body: string;
};
type Delivery = {
  kind?: string;
  url: string;
  method?: string;
  format: string;
  headers?: Record<string, string>;
  template?: string | null;
  roomId?: string | null;
  email?: EmailDelivery | null;
};
type Trigger = {
  id: string;
  name: string;
  enabled: boolean;
  projectIds: string[];
  events: string[];
  filter: unknown;
  delivery: Delivery;
  secretMasked: string | null;
  retry?: { maxAttempts: number; backoffMs: number };
  createdAt?: string;
  createdBy?: string | null;
  lastDeliveryAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
};

const triggers = ref<Trigger[]>([]);
const supportedEvents = ref<string[]>([]);
const supportedFormats = ref<string[]>(["tracker-v1", "slack", "discord", "google-chat", "chatto", "custom"]);
// Subject/body templates the server falls back to when the operator leaves them empty — shown as placeholders.
const emailDefaults = ref<{ subject: string; html: string; text: string }>({ subject: "", html: "", text: "" });
// List filter: triggers without projectIds apply everywhere, so they stay visible under any project.
const projectFilter = ref("");
const loading = ref(false);
const saving = ref(false);
const busyDelete = ref<string | null>(null);
const busyTest = ref<string | null>(null);
const busyEnable = ref<string | null>(null);

async function toggleEnabled(tr: Trigger) {
  if (busyEnable.value) return;
  const next = !tr.enabled;
  tr.enabled = next; // optimistic update
  busyEnable.value = tr.id;
  try {
    await patch(`/manage/triggers/${tr.id}`, { enabled: next });
  } catch (err: any) {
    tr.enabled = !next; // roll back
    await dialog.alert({ message: err?.message || t("views.triggers.saveError") });
  } finally {
    busyEnable.value = null;
  }
}
const secretLoading = ref(false);
const revealedSecret = ref<string | null>(null);
const secretCopyDone = ref(false);

async function copyRevealedSecret() {
  if (!revealedSecret.value) return;
  try {
    await navigator.clipboard.writeText(revealedSecret.value);
    secretCopyDone.value = true;
    setTimeout(() => { secretCopyDone.value = false; }, 1500);
  } catch { /* ignore clipboard permission denial */ }
}
function dismissRevealedSecret() {
  revealedSecret.value = null;
  secretCopyDone.value = false;
}

// ── presets ──
type Preset = {
  id: string;
  nameKey: string;
  descKey: string;
  build: () => Trigger & { secret?: string };
};
const PRESETS: Preset[] = [
  {
    id: "audio-to-stt",
    nameKey: "views.triggers.preset.audioStt.name",
    descKey: "views.triggers.preset.audioStt.desc",
    build: () => ({
      id: "",
      name: t('views.triggerSettings.presets.callRecordingStt'),
      enabled: true,
      projectIds: [],
      events: ["attachment.added"],
      filter: { "attachment.mime": { "$prefix": "audio/" } },
      delivery: {
        url: "https://stt.internal.example.com/jobs",
        method: "POST",
        format: "tracker-v1",
        headers: { Authorization: "Bearer <ec2-token>" },
        template: "",
      },
      secretMasked: null,
    }),
  },
  {
    id: "issue-to-slack",
    nameKey: "views.triggers.preset.issueSlack.name",
    descKey: "views.triggers.preset.issueSlack.desc",
    build: () => ({
      id: "",
      name: t('views.triggerSettings.presets.newIssueSlack'),
      enabled: true,
      projectIds: [],
      events: ["issue.created", "release.completed"],
      filter: null,
      delivery: {
        url: "https://hooks.slack.com/services/...",
        method: "POST",
        format: "slack",
        headers: {},
        template: "",
      },
      secretMasked: null,
    }),
  },
];
const presetOpen = ref(false);

const projects = computed(() => issueStore.projects || []);
const projectLabel = (id: string) => {
  const p = projects.value.find(x => x.id === id || x.prefix === id);
  return p ? `${p.name}` : id;
};

const emptyEmail = (): EmailDelivery => ({ to: [], cc: [], from: "", subject: "", bodyFormat: "html", body: "" });

// The form always carries a delivery.email object to bind to, even for webhook triggers
// (the server omits it on those).
type TriggerForm = Trigger & { secret?: string; delivery: Delivery & { email: EmailDelivery } };

const emptyForm = (): TriggerForm => ({
  id: "",
  name: "",
  enabled: true,
  projectIds: [],
  events: [],
  filter: null,
  delivery: { kind: "webhook", url: "", method: "POST", format: "tracker-v1", headers: {}, template: "", roomId: "", email: emptyEmail() },
  secretMasked: null,
});

const form = ref<TriggerForm>(emptyForm());
const formOpen = ref(false);
const headersText = ref("");
const headersError = ref("");
const filterText = ref("");
const filterError = ref("");
// Recipients are edited as comma-separated text and parsed on save (same pattern as headersText).
const emailToText = ref("");
const emailCcText = ref("");

const isEmail = computed(() => form.value.delivery.kind === "email");
const emailBodyPlaceholder = computed(() =>
  form.value.delivery.email?.bodyFormat === "text" ? emailDefaults.value.text : emailDefaults.value.html
);

const filteredTriggers = computed(() => {
  const pid = projectFilter.value;
  if (!pid) return triggers.value;
  return triggers.value.filter(tr => !tr.projectIds.length || tr.projectIds.includes(pid));
});

function recipientsLabel(tr: Trigger): string {
  const to = tr.delivery.email?.to || [];
  if (!to.length) return "—";
  return to.length > 1 ? `${to[0]} +${to.length - 1}` : String(to[0]);
}

// Deep-copies a trigger into a form object and seeds the recipient text fields.
function toForm(tr: Trigger & { secret?: string }): TriggerForm {
  const copy = JSON.parse(JSON.stringify(tr)) as TriggerForm;
  copy.delivery.email = { ...emptyEmail(), ...(tr.delivery.email || {}) };
  emailToText.value = copy.delivery.email.to.join(", ");
  emailCcText.value = copy.delivery.email.cc.join(", ");
  seedFilterUi(tr.filter);
  return copy;
}

function parseAddresses(text: string): string[] {
  return text.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
}

async function loadAll() {
  loading.value = true;
  try {
    const [evRes, list] = await Promise.all([
      get<{ events: string[]; formats: string[]; emailDefaults?: { subject: string; html: string; text: string } }>("/manage/triggers/events"),
      get<Trigger[]>("/manage/triggers"),
    ]);
    supportedEvents.value = evRes.events || [];
    if (evRes.formats?.length) supportedFormats.value = evRes.formats;
    if (evRes.emailDefaults) emailDefaults.value = evRes.emailDefaults;
    triggers.value = list || [];
  } finally {
    loading.value = false;
  }
}

onMounted(loadAll);

const formatGuideOpen = ref(false);
const copiedFormat = ref<string>("");

const formatExamples = computed<Record<string, { desc: string; code: string }>>(() => ({
  "tracker-v1": {
    desc: t("views.triggers.formatGuide.trackerV1"),
    code: `// headers
// Content-Type: application/json
// X-Event-Type: issue.created
// X-Tracker-Delivery-Id: <uuid>
// X-Tracker-Timestamp: <iso>
// X-Signature: sha256=<hex(HMAC-SHA256(secret, raw body))>
{
  "id": "8f1a2b3c-...-...",
  "type": "issue.created",
  "occurredAt": "2026-01-01T00:00:00.000Z",
  "projectId": "FON",
  "projectName": "Fongabi",
  "actor": { "userId": "u_123", "name": "홍길동" },
  "data": {
    "issue": { "code": "FON-1", "title": "예시 이슈", "status": "todo" }
  }
}`,
  },
  "slack": {
    desc: t("views.triggers.formatGuide.slack"),
    code: `{
  "text": "🆕 FON-1 이슈 등록: 예시 이슈"
}`,
  },
  "discord": {
    desc: t("views.triggers.formatGuide.discord"),
    code: `{
  "content": "🆕 FON-1 이슈 등록: 예시 이슈"
}`,
  },
  "google-chat": {
    desc: t("views.triggers.formatGuide.googleChat"),
    code: `{
  "cardsV2": [
    {
      "cardId": "issue-created",
      "card": {
        "header": { "title": "FON-1 · 예시 이슈" },
        "sections": [
          { "widgets": [ { "decoratedText": { "text": "홍길동 등록" } } ] }
        ]
      }
    }
  ]
}`,
  },
  "chatto": {
    desc: t("views.triggers.formatGuide.chatto"),
    code: `// URL: https://<chatto-host>/api/connect/chatto.api.v1.MessageService/CreateMessage
// Headers: Authorization: Bearer <bot token>
// Room ID: the target room_id (included in the body below automatically)
{
  "room_id": "room_...",
  "body": "🆕 FON-1 이슈 등록: 예시 이슈"
}`,
  },
  "custom": {
    desc: t("views.triggers.formatGuide.custom"),
    code: `// Written into delivery.template (Handlebars dot-path)
{
  "event": "{{event}}",
  "code": "{{issue.code}}",
  "title": "{{issue.title}}",
  "actor": "{{actor.name}}"
}`,
  },
}));

function toggleFormatGuide() {
  if (formatGuideOpen.value) { formatGuideOpen.value = false; return; }
  formatGuideOpen.value = true;
  copiedFormat.value = "";
}

async function copyFormatExample(fmt: string, code: string) {
  try {
    await navigator.clipboard.writeText(code);
    copiedFormat.value = fmt;
    setTimeout(() => { if (copiedFormat.value === fmt) copiedFormat.value = ""; }, 1500);
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t('views.triggerSettings.copyFailed') });
  }
}

// ── filter DSL guide ──
const filterGuideOpen = ref(false);

const filterExamples = computed<Record<string, { desc: string; code: string }>>(() => ({
  audio: {
    desc: t("views.triggers.filterGuide.exampleAudio"),
    code: `{
  "attachment.mime": { "$prefix": "audio/" }
}`,
  },
  urgent: {
    desc: t("views.triggers.filterGuide.exampleUrgent"),
    code: `{
  "all": [
    { "issue.priority": { "$in": ["urgent", "critical"] } },
    { "issue.assigneeId": { "$exists": true } }
  ]
}`,
  },
  excludeBot: {
    desc: t("views.triggers.filterGuide.exampleExcludeBot"),
    code: `{
  "none": [
    { "actor.userId": { "$prefix": "bot_" } }
  ]
}`,
  },
}));

function toggleFilterGuide() {
  filterGuideOpen.value = !filterGuideOpen.value;
}

// ── HMAC signature verification sample ──
const hmacGuideOpen = ref(false);

const hmacExamples = computed<Record<string, { desc: string; code: string }>>(() => ({
  "node/express": {
    desc: t("views.triggers.hmacGuide.nodeExpressDesc"),
    code: `const crypto = require('crypto');

app.post('/webhook', express.json({
  verify: (req, res, buf) => { req.rawBody = buf; } // keep the raw bytes
}), (req, res) => {
  const expected = 'sha256=' + crypto
    .createHmac('sha256', SECRET)
    .update(req.rawBody)
    .digest('hex');
  const given = req.headers['x-signature'] || '';

  const ok = given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));

  if (!ok) return res.status(401).send('invalid signature');
  // verification passed → continue
});`,
  },
}));

function toggleHmacGuide() {
  if (hmacGuideOpen.value) { hmacGuideOpen.value = false; return; }
  hmacGuideOpen.value = true;
  copiedFormat.value = "";
}

// ── email template variables ──
const emailVarGuideOpen = ref(false);
const EMAIL_VARS = ["event", "code", "title", "link", "projectName", "actorName", "occurredAt"];
// Braces cannot be written inline in the template — the closing pair would end the interpolation.
const varTag = (v: string) => `{${"{"}${v}}}`;

function toggleEmailVarGuide() {
  if (emailVarGuideOpen.value) { emailVarGuideOpen.value = false; return; }
  emailVarGuideOpen.value = true;
  copiedFormat.value = "";
}

const closeOverlays = () => { presetOpen.value = false; formatGuideOpen.value = false; filterGuideOpen.value = false; hmacGuideOpen.value = false; emailVarGuideOpen.value = false; };
onMounted(() => { document.addEventListener("click", closeOverlays); });
onUnmounted(() => { document.removeEventListener("click", closeOverlays); });

function openCreate() {
  form.value = toForm(emptyForm());
  headersText.value = "";
  filterText.value = "";
  headersError.value = "";
  filterError.value = "";
  dismissRevealedSecret();
  formOpen.value = true;
}

function applyPreset(preset: Preset) {
  const data = preset.build();
  form.value = toForm(data);
  headersText.value = Object.entries(data.delivery.headers || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  filterText.value = data.filter ? JSON.stringify(data.filter, null, 2) : "";
  headersError.value = "";
  filterError.value = "";
  presetOpen.value = false;
  dismissRevealedSecret();
  formOpen.value = true;
}

function openEdit(tr: Trigger) {
  form.value = toForm(tr);
  headersText.value = Object.entries(tr.delivery.headers || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  filterText.value = tr.filter ? JSON.stringify(tr.filter, null, 2) : "";
  headersError.value = "";
  filterError.value = "";
  dismissRevealedSecret();
  formOpen.value = true;
  if (tr.delivery.kind !== "email") viewSecret(tr.id);
}

function closeForm() {
  formOpen.value = false;
  dismissRevealedSecret();
}

// ESC/overlay/cancel — registers in modalStack and confirms when there are changes.
const snapForm = () => JSON.stringify({ f: form.value, h: headersText.value, fl: filterText.value, sf: simpleFilter.value, to: emailToText.value, cc: emailCcText.value });
const formSnapshot = ref("");
watch(formOpen, (open) => { if (open) formSnapshot.value = snapForm(); });
const { requestClose: requestCloseForm, zIndex: formZ } = useToggleModalDismiss(formOpen, {
  onClose: closeForm,
  isDirty: () => formOpen.value && snapForm() !== formSnapshot.value,
});

// all-projects toggle — clicking again when already selected does not unselect.
// deselection only happens automatically when another project is selected.
// if the model does not change, Vue does not resync the DOM checkbox, so force-restore via ref.
const allProjectsInputRef = ref<HTMLInputElement | null>(null);
const allProjectsSelected = computed<boolean>({
  get: () => form.value.projectIds.length === 0,
  set: (v: boolean) => {
    if (v) {
      form.value.projectIds = [];
    } else if (form.value.projectIds.length === 0) {
      // already all-selected and user tries to deselect → keep model as-is, restore DOM checkbox state only
      nextTick(() => {
        if (allProjectsInputRef.value) allProjectsInputRef.value.checked = true;
      });
    }
  },
});
function toggleProject(id: string) {
  const idx = form.value.projectIds.indexOf(id);
  if (idx >= 0) form.value.projectIds.splice(idx, 1);
  else form.value.projectIds.push(id);
}
function toggleEvent(ev: string) {
  const idx = form.value.events.indexOf(ev);
  if (idx >= 0) form.value.events.splice(idx, 1);
  else form.value.events.push(ev);
}

function parseHeaders(): Record<string, string> | null {
  const lines = headersText.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const out: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 1) {
      headersError.value = t("views.triggers.headersParseError", { line });
      return null;
    }
    const k = line.slice(0, colon).trim();
    const v = line.slice(colon + 1).trim();
    if (!k) {
      headersError.value = t("views.triggers.headersParseError", { line });
      return null;
    }
    out[k] = v;
  }
  headersError.value = "";
  return out;
}

// ── filter builder ──
// The JSON DSL is the source of truth on the server; these checkboxes cover the common subset
// (priority / status / type / attachment kind, ANDed together). Anything else stays in JSON mode.
type SimpleKey = "priority" | "status" | "type" | "attachment";
type SimpleFilter = Record<SimpleKey, string[]>;
const MIME_PREFIX: Record<string, string> = { image: "image/", audio: "audio/", video: "video/" };
const FIELD_OF: Record<string, SimpleKey> = {
  "issue.priority": "priority",
  "issue.status": "status",
  "issue.type": "type",
};

const emptySimpleFilter = (): SimpleFilter => ({ priority: [], status: [], type: [], attachment: [] });
const simpleFilter = ref<SimpleFilter>(emptySimpleFilter());
const filterMode = ref<"simple" | "advanced">("simple");

const simpleFilterGroups = computed(() => {
  const groups: { key: SimpleKey; label: string; options: { value: string; label: string }[] }[] = [
    {
      key: "priority",
      label: t("views.triggers.filterGroup.priority"),
      options: issueStore.priorityOptions.map(p => ({ value: p, label: priorityLabelMap[p] || p })),
    },
  ];
  if (issueStore.statusOptions.length) {
    groups.push({
      key: "status",
      label: t("views.triggers.filterGroup.status"),
      options: issueStore.statusOptions.map(st => ({ value: st, label: statusLabelMap[st] || st })),
    });
  }
  if (issueStore.typeOptions.length) {
    groups.push({
      key: "type",
      label: t("views.triggers.filterGroup.type"),
      options: issueStore.typeOptions.map(ty => ({ value: ty, label: typeLabelMap[ty] || ty })),
    });
  }
  // Attachment kind only matters for attachment events — hidden until one is selected (or already set).
  if (form.value.events.some(ev => ev.startsWith("attachment.")) || simpleFilter.value.attachment.length) {
    groups.push({
      key: "attachment",
      label: t("views.triggers.filterGroup.attachment"),
      options: Object.keys(MIME_PREFIX).map(k => ({ value: k, label: t(`views.triggers.attachmentKind.${k}`) })),
    });
  }
  return groups;
});

function toggleSimpleFilter(key: SimpleKey, value: string) {
  const list = simpleFilter.value[key];
  const idx = list.indexOf(value);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(value);
}

// Checkbox state → DSL. Groups are ANDed; values inside a group are ORed.
function buildSimpleFilter(sf: SimpleFilter): unknown {
  const clauses: any[] = [];
  for (const [key, field] of Object.entries(FIELD_OF)) {
    if (sf[field].length) clauses.push({ [key]: { $in: [...sf[field]] } });
  }
  if (sf.attachment.length) {
    const mimes = sf.attachment.map(k => ({ "attachment.mime": { $prefix: MIME_PREFIX[k] } }));
    clauses.push(mimes.length === 1 ? mimes[0] : { any: mimes });
  }
  if (!clauses.length) return null;
  return clauses.length === 1 ? clauses[0] : { all: clauses };
}

// DSL → checkbox state, or null when the filter is richer than the checkboxes can express.
function parseSimpleFilter(filter: any): SimpleFilter | null {
  if (!filter) return emptySimpleFilter();
  if (typeof filter !== "object" || Array.isArray(filter)) return null;
  const clauses: any[] = Array.isArray(filter.all) ? filter.all : [filter];
  const out = emptySimpleFilter();
  const mimeKind = (prefix: unknown) => Object.keys(MIME_PREFIX).find(k => MIME_PREFIX[k] === prefix);
  for (const clause of clauses) {
    if (!clause || typeof clause !== "object" || Array.isArray(clause)) return null;
    const keys = Object.keys(clause);
    if (keys.length !== 1) return null;
    const key = String(keys[0]);
    const val = clause[key];
    if (key === "any") {
      if (!Array.isArray(val) || !val.length) return null;
      for (const sub of val) {
        const kind = mimeKind(sub?.["attachment.mime"]?.["$prefix"]);
        if (!kind || Object.keys(sub || {}).length !== 1) return null;
        out.attachment.push(kind);
      }
      continue;
    }
    if (key === "attachment.mime") {
      const kind = mimeKind(val?.["$prefix"]);
      if (!kind) return null;
      out.attachment.push(kind);
      continue;
    }
    const field = FIELD_OF[key];
    if (!field) return null;
    const list = val?.["$in"];
    if (!Array.isArray(list) || !list.every((x: unknown) => typeof x === "string")) return null;
    out[field] = [...list];
  }
  return out;
}

// Opens the filter in the checkbox view when it fits, in JSON otherwise.
function seedFilterUi(filter: unknown) {
  const parsed = parseSimpleFilter(filter);
  simpleFilter.value = parsed || emptySimpleFilter();
  filterMode.value = parsed ? "simple" : "advanced";
}

async function setFilterMode(mode: "simple" | "advanced") {
  if (mode === filterMode.value) return;
  if (mode === "advanced") {
    const built = buildSimpleFilter(simpleFilter.value);
    filterText.value = built ? JSON.stringify(built, null, 2) : "";
    filterError.value = "";
    filterMode.value = "advanced";
    return;
  }
  let json: unknown;
  try { json = parseFilter(); } catch { json = undefined; }
  const simple = json === undefined ? null : parseSimpleFilter(json);
  if (!simple) {
    const ok = await dialog.confirm({ message: t("views.triggers.filterModeLossWarning"), danger: true });
    if (!ok) return;
  }
  simpleFilter.value = simple || emptySimpleFilter();
  filterError.value = "";
  filterMode.value = "simple";
}

function parseFilter(): unknown {
  const s = filterText.value.trim();
  if (!s) { filterError.value = ""; return null; }
  try {
    const parsed = JSON.parse(s);
    filterError.value = "";
    return parsed;
  } catch (err: any) {
    filterError.value = String(err?.message || err);
    throw err;
  }
}

async function saveTrigger() {
  if (saving.value) return;
  let headers: Record<string, string> = {};
  if (!isEmail.value) {
    const parsed = parseHeaders();
    if (parsed === null) return;
    headers = parsed;
  }
  let filter: unknown = null;
  if (filterMode.value === "simple") {
    filter = buildSimpleFilter(simpleFilter.value);
  } else {
    try { filter = parseFilter(); } catch { return; }
  }

  const email = form.value.delivery.email || emptyEmail();
  const body: any = {
    name: form.value.name,
    enabled: form.value.enabled,
    projectIds: form.value.projectIds,
    events: form.value.events,
    filter,
    delivery: isEmail.value
      ? {
        kind: "email",
        email: {
          to: parseAddresses(emailToText.value),
          cc: parseAddresses(emailCcText.value),
          from: (email.from || "").trim(),
          subject: email.subject || "",
          bodyFormat: email.bodyFormat || "html",
          body: email.body || "",
        },
      }
      : {
        kind: "webhook",
        url: form.value.delivery.url,
        method: form.value.delivery.method || "POST",
        format: form.value.delivery.format,
        headers,
        template: form.value.delivery.format === "custom"
          ? (form.value.delivery.template || "")
          : null,
        roomId: form.value.delivery.format === "chatto"
          ? (form.value.delivery.roomId || "").trim()
          : null,
      },
  };

  saving.value = true;
  try {
    if (form.value.id) {
      await patch(`/manage/triggers/${form.value.id}`, body);
    } else {
      // The generated HMAC secret is not shown here — the form closes on create, and reopening
      // the trigger for edit reveals it again through GET /triggers/:id/secret.
      await post<Trigger>("/manage/triggers", body);
    }
    closeForm();
    await loadAll();
  } finally {
    saving.value = false;
  }
}

async function viewSecret(id: string) {
  if (secretLoading.value) return;
  secretLoading.value = true;
  try {
    const res = await get<{ secret: string }>(`/manage/triggers/${id}/secret`);
    revealedSecret.value = res.secret || "";
    secretCopyDone.value = false;
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t("views.triggers.viewSecretError") });
  } finally {
    secretLoading.value = false;
  }
}

async function removeTrigger(tr: Trigger) {
  if (busyDelete.value) return;
  if (!(await dialog.confirm({
    message: t("views.triggers.deleteConfirm", { name: tr.name }),
    danger: true,
  }))) return;
  busyDelete.value = tr.id;
  try {
    await del(`/manage/triggers/${tr.id}`);
    await loadAll();
  } finally {
    busyDelete.value = null;
  }
}

async function testFire(tr: Trigger) {
  if (busyTest.value) return;
  busyTest.value = tr.id;
  try {
    const result = await post<{ ok: boolean; status?: number; attempts: number; error?: string }>(
      `/manage/triggers/${tr.id}/test`,
      {}
    );
    await dialog.alert({
      title: result.ok ? t("views.triggers.testOk") : t("views.triggers.testFailed"),
      message: result.ok
        ? t("views.triggers.testOkMessage", { status: result.status, attempts: result.attempts })
        : t("views.triggers.testFailedMessage", { error: result.error || "?", attempts: result.attempts }),
    });
    await loadAll();
  } finally {
    busyTest.value = null;
  }
}

function formatUrl(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}
function formatTs(ts: string): string {
  try {
    const d = new Date(ts);
    return d.toLocaleString();
  } catch { return ts; }
}
function lastStatusClass(tr: Trigger): string {
  const s = String(tr.lastStatus || "");
  if (!s || s === "—") return "neutral";
  if (s.startsWith("error")) return "danger";
  const code = Number(s);
  if (!Number.isNaN(code)) {
    if (code >= 200 && code < 300) return "success";
    return "danger";
  }
  return "neutral";
}

// ── delivery history modal ──
interface DeliveryItem {
  id: string;
  triggerId: string;
  projectId: string | null;
  subjectCode: string | null;
  subjectTitle: string | null;
  eventType: string | null;
  status: string;
  statusCode: number | null;
  attempts: number;
  error: string | null;
  responseSnippet: string | null;
  ts: string;
}
const deliveryModal = ref<Trigger | null>(null);
const deliveryItems = ref<DeliveryItem[]>([]);
const deliveryLoading = ref(false);

// Delivery rows link to the issue by code; release codes have no such route, so they stay plain text.
function issueHref(d: DeliveryItem): string {
  if (!d.subjectCode || (d.eventType || "").startsWith("release.")) return "";
  return router.resolve({ path: `/issue/${d.subjectCode}` }).href;
}

function projectNameOf(id: string | null): string {
  if (!id) return "—";
  return projects.value.find((p) => p.id === id)?.name || id;
}
function projectColorOf(id: string | null): string {
  if (!id) return "var(--neutral-300)";
  return projects.value.find((p) => p.id === id)?.color || "var(--neutral-300)";
}

function eventLabel(ev: string | null): string {
  if (!ev) return "—";
  // return original key if i18n key does not exist
  const key = `views.triggers.eventNames.${ev}`;
  const label = t(key);
  return label === key ? ev : label;
}

// chip tone class per event namespace — overrides the chip default colour
function eventToneClass(ev: string | null): string {
  if (!ev) return "";
  const ns = ev.split(".")[0];
  switch (ns) {
    case "issue": return "ev-issue";
    case "comment": return "ev-comment";
    case "release": return "ev-release";
    case "attachment": return "ev-attachment";
    default: return "";
  }
}

// group events into 4 columns by namespace (issue/comment/attachment/release). issue.* events like unblock go into the issue column automatically.
const EVENT_GROUP_ORDER = ["issue", "comment", "attachment", "release"] as const;
const eventGroups = computed(() => {
  const byNs: Record<string, string[]> = {};
  for (const ev of supportedEvents.value) {
    const ns = ev.split(".")[0];
    if (!ns) continue;
    if (!byNs[ns]) byNs[ns] = [];
    byNs[ns]!.push(ev);
  }
  return EVENT_GROUP_ORDER.filter((ns) => byNs[ns]).map((ns) => ({
    ns,
    title: t(`views.triggers.eventGroups.${ns}`),
    events: byNs[ns],
  }));
});

const expandedDelivery = ref<string>("");
function toggleDelivery(id: string) {
  expandedDelivery.value = expandedDelivery.value === id ? "" : id;
}

function truncate(s: string | null, n: number): string {
  if (!s) return "";
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function prettyResponse(d: DeliveryItem): string {
  const raw = d.error || d.responseSnippet || "";
  if (!raw) return "";
  // pretty-print if JSON-parseable, otherwise return raw
  try {
    const obj = JSON.parse(raw);
    return JSON.stringify(obj, null, 2);
  } catch {
    return raw;
  }
}

function deliveryStatusClass(d: DeliveryItem): string {
  const s = String(d.status || "");
  if (d.statusCode && d.statusCode >= 200 && d.statusCode < 300) return "success";
  if (d.statusCode && d.statusCode >= 300) return "danger";
  if (s.startsWith("error") || s === "failed") return "danger";
  if (s === "rate_limited") return "neutral";
  return "neutral";
}

async function fetchDeliveries(triggerId: string) {
  deliveryLoading.value = true;
  try {
    const items = await get<DeliveryItem[]>(`/manage/triggers/${triggerId}/deliveries?limit=50`);
    deliveryItems.value = Array.isArray(items) ? items : [];
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t("views.triggers.deliveriesError") });
    deliveryItems.value = [];
  } finally {
    deliveryLoading.value = false;
  }
}

// Delivery history modal (read-only) — registers in modalStack only, nothing is edited.
const deliveryOpen = computed(() => !!deliveryModal.value);
const { requestClose: requestCloseDelivery, zIndex: deliveryZ } = useToggleModalDismiss(deliveryOpen, {
  onClose: closeDeliveryModal,
});

async function openDeliveries(tr: Trigger) {
  deliveryModal.value = tr;
  deliveryItems.value = [];
  await fetchDeliveries(tr.id);
}
function closeDeliveryModal() {
  deliveryModal.value = null;
  deliveryItems.value = [];
}
async function reloadDeliveries() {
  if (deliveryModal.value) await fetchDeliveries(deliveryModal.value.id);
}
</script>

<style scoped lang="scss">
.trg-tabs {
  display: flex;
  gap: var(--space-1);
  border-bottom: 1px solid var(--neutral-200);
  margin-bottom: var(--space-4);
}
.trg-tab {
  padding: var(--space-2) var(--space-4);
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  font-size: var(--text-sm);
  color: var(--neutral-600);
  cursor: pointer;

  &.on {
    color: var(--primary-500);
    border-bottom-color: var(--primary-500);
    font-weight: 600;
  }
}

.triggers-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
}

/* .card / .card-title / .card-head / .card-title-icon / .card-desc come from the global stylesheet (main.scss). Inside .card-head the title has margin 0. */
.card-head { margin-bottom: var(--space-2); }
.card-title { margin: 0; }

.trigger-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.trigger-row {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
  display: grid;
  gap: 6px;
}

.trigger-row-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.trigger-name {
  font-size: var(--text-sm);
  color: var(--neutral-900);
  font-weight: 600;
}

.badge {
  font-size: var(--text-xxs);
  font-weight: 700;
  text-transform: uppercase;
  padding: 2px 6px;
  border-radius: var(--radius-full);
  background: var(--success-light);
  color: var(--success-dark);

  &.off {
    background: var(--neutral-100);
    color: var(--neutral-500);
  }
}

.chip {
  font-size: var(--text-xs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-700);
  border: 1px solid var(--neutral-100);
  white-space: nowrap;

  &.url {
    color: var(--primary-700);
    background: var(--primary-50);
    border-color: var(--primary-200);
  }

  &.format {
    color: var(--purple-dark);
    background: var(--purple-light);
    border: none;
  }

  &.kind {
    font-weight: 600;

    &.kind-webhook {
      color: var(--info-dark);
      background: var(--info-light);
      border: none;
    }

    &.kind-email {
      color: var(--success-dark);
      background: var(--success-light);
      border: none;
    }
  }

  &.all {
    color: var(--neutral-500);
  }

  &.pid {
    color: var(--neutral-800);
  }

  &.ev {
    color: var(--neutral-800);
  }

  &.success {
    background: var(--success-light);
    color: var(--success-dark);
    border: none;
  }

  &.danger {
    background: var(--danger-light);
    color: var(--danger-dark);
    border: none;
  }

  &.neutral {
    background: var(--neutral-100);
    color: var(--neutral-500);
  }

  /* tone per event namespace — uses a separate hue to avoid clashing with the action button palette (info/primary/neutral/danger) */
  &.ev-issue {
    background: var(--purple-light);
    color: var(--purple-dark);
    border-color: transparent;
  }

  &.ev-comment {
    background: var(--success-light);
    color: var(--success-dark);
    border-color: transparent;
  }

  &.ev-release {
    background: var(--warning-light);
    color: var(--warning-dark);
    border-color: transparent;
  }

  &.ev-attachment {
    background: var(--info-light);
    color: var(--info-dark);
    border-color: transparent;
  }
}

.hint-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  padding: 1px 5px;
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-sm);
  color: var(--neutral-700);
}

.format-field {
  position: relative;
}

.format-label-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.format-info-btn {
  height: 16px;
  line-height: 1;
  border-radius: var(--radius-sm);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-50);
  color: var(--neutral-600);
  font-size: var(--text-xxs);
  font-weight: 600;
  font-family: var(--font-mono);
  letter-spacing: 0.2px;
  cursor: pointer;
  padding: 0 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;

  &:hover {
    color: var(--primary-700);
    background: var(--primary-50);
    border-color: var(--primary-200);
  }
}

/* .format-guide-pop lives in body via Teleport. styles in the non-scoped block at the bottom of the file. */

.trigger-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--text-xs);

  .meta-label {
    color: var(--neutral-500);
  }

  .ts {
    color: var(--neutral-500);
  }
}

.trigger-row-actions {
  display: flex;
  gap: 4px;
  align-items: center;
  justify-content: flex-end;
}

/* trigger row action tones — colour by action type (base `.btn-action` from main.scss) */
.btn-action {
  &.act-test {
    background: var(--info-light);
    color: var(--info-dark);
    border-color: var(--info-light);

    &:hover:not(:disabled) {
      filter: brightness(0.95);
      border-color: var(--info-base, var(--info-dark));
    }
  }

  &.act-history {
    background: var(--neutral-50);
    color: var(--neutral-800);
    border-color: var(--neutral-200);

    &:hover:not(:disabled) {
      background: var(--neutral-100);
      border-color: var(--neutral-300);
    }
  }

  /* edit/delete — same neutral tone as settings/user-manage pages (action tones apply to test/history only) */
  &.act-edit {
    background: transparent;
    color: var(--neutral-500);
    border-color: transparent;

    &:hover:not(:disabled) {
      background: var(--neutral-100);
      color: var(--neutral-800);
      border-color: transparent;
    }
  }

  &.act-delete {
    background: transparent;
    /* Red before the hover, matching .btn-action.danger in main.scss. */
    color: var(--danger-base);
    border-color: transparent;

    &:hover:not(:disabled) {
      background: var(--danger-light);
      color: var(--danger-base);
      border-color: transparent;
      filter: none;
    }
  }
}

/* ── preset dropdown ── */
.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.preset-dd {
  position: relative;
}

.preset-dd-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  min-width: 280px;
  max-width: 360px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 4px;
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.preset-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  text-align: left;
  border: none;
  background: none;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  cursor: pointer;
  font: inherit;

  strong {
    font-size: var(--text-sm);
    color: var(--neutral-900);
    font-weight: 600;
  }

  &:hover {
    background: var(--neutral-50);
  }
}

.preset-desc {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  line-height: 1.4;
}


.modal {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  width: min(640px, 100%);
  max-height: 90vh;
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-height: 0;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.modal-title {
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-900);
  margin: 0;
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
  margin: 0 calc(var(--space-5) * -1) calc(var(--space-5) * -1);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
}

.foot-enable {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-right: auto;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;
  user-select: none;

  input { position: absolute; opacity: 0; width: 0; height: 0; }
}

.foot-enable-track {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: var(--radius-full);
  background: var(--neutral-300);
  transition: background 0.15s;
  flex-shrink: 0;

  &::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--neutral-0);
    transition: transform 0.15s;
  }
}
.foot-enable input:checked + .foot-enable-track { background: var(--primary-500); }
.foot-enable input:checked + .foot-enable-track::after { transform: translateX(16px); }
.foot-enable input:disabled + .foot-enable-track { opacity: 0.6; }

/* Inline toggle on a list row — drops the automatic right alignment and takes the badge's place */
.row-enable { margin-right: auto; }

.modal-subtitle {
  font-size: var(--text-xs);
  font-weight: 400;
  color: var(--neutral-500);
  margin-left: 6px;
}

.modal-deliveries {
  width: min(900px, 100%);
}

.del-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
}

.del-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-xs);

  thead th {
    text-align: left;
    padding: 8px 10px;
    background: var(--neutral-50);
    color: var(--neutral-600);
    font-weight: 600;
    border-bottom: 1px solid var(--neutral-100);
    white-space: nowrap;
  }

  tbody td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--neutral-50);
    color: var(--neutral-800);
    vertical-align: top;
  }

  tbody tr.has-detail td {
    border-bottom: none;
  }

  tbody tr.detail-row td {
    padding: 0 10px 10px 10px;
    background: var(--neutral-25, var(--neutral-50));
  }

  td.ts {
    white-space: nowrap;
    color: var(--neutral-600);
  }

  td.num {
    text-align: right;
    color: var(--neutral-600);
  }

  td.resp {
    max-width: 320px;
    color: var(--neutral-600);
    word-break: break-word;
  }

  td.subj {
    max-width: 260px;
  }
}

.subj-code {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--primary-700);
  text-decoration: none;
  white-space: nowrap;

  &:hover {
    text-decoration: underline;
  }

  &.plain {
    color: var(--neutral-700);
  }
}

.subj-title {
  display: block;
  margin-top: 2px;
  color: var(--neutral-600);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proj-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--neutral-50);
  font-size: var(--text-xs);
  white-space: nowrap;
}

.proj-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.text-muted {
  color: var(--neutral-300);
}

.resp-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  color: var(--neutral-700);
  font: inherit;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  text-align: left;
  max-width: 100%;

  &:hover {
    color: var(--primary-700);
  }

  svg {
    transition: transform 0.12s;
    flex-shrink: 0;
    opacity: 0.6;
  }

  &.open svg {
    transform: rotate(180deg);
  }
}

.resp-preview {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.resp-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.resp-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.resp-card-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

.resp-detail {
  margin: 0;
  padding: 8px 10px;
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-800);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 280px;
  overflow-y: auto;
}

.empty {
  color: var(--neutral-500);
  padding: var(--space-5);
  background: var(--neutral-50);
  border-radius: var(--radius-md);
}

/* mobile: fullscreen modal + action/history table readability */
@media (max-width: 768px) {
  .modal-overlay {
    padding: 0;
  }

  .modal {
    width: 100%;
    max-width: 100%;
    max-height: 100vh;
    height: 100vh;
    border-radius: 0;
  }

  /* trigger row actions — keep test/history labels on mobile; edit/delete are icon-only (handled in markup) */
  .trigger-row-actions .btn-action {
    padding: 4px 6px;
  }

  .trigger-row-actions .btn-action.icon-only {
    padding: 5px;
  }

  /* delivery history: table → card layout */
  .del-table-wrap {
    border: none;
    background: transparent;
  }

  .del-table {
    display: block;
    width: 100%;

    thead {
      display: none;
    }

    tbody,
    tr,
    td {
      display: block;
      width: 100%;
    }

    tbody tr {
      background: var(--neutral-0);
      border: 1px solid var(--neutral-100);
      border-radius: var(--radius-md);
      padding: 10px 12px;
      margin-bottom: 8px;
      display: grid;
      grid-template-columns: auto 1fr;
      column-gap: 8px;
      row-gap: 4px;
    }

    tbody td {
      padding: 0;
      border: none;

      &::before {
        content: attr(data-label);
        color: var(--neutral-500);
        font-size: var(--text-xs);
        font-weight: 600;
        margin-right: 6px;
      }
    }

    /* response cell spans full card width */
    tbody td.resp {
      grid-column: 1 / -1;
      max-width: 100%;
    }

    tbody td.ts {
      grid-column: 1 / -1;
      color: var(--neutral-500);
      font-size: var(--text-xs);
    }

    tbody td.ts::before {
      display: none;
    }

    /* timestamp without label */
  }
}

.secret-reveal-row { display: flex; gap: 6px; align-items: center; }
.secret-reveal-value {
  flex: 1;
  display: flex;
  align-items: center;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  word-break: break-all;
  background: var(--neutral-0);
  padding: 6px 8px;
  min-height: 30px;
  box-sizing: border-box;
  border-radius: var(--radius-sm);
  border: 1px solid var(--neutral-200);
  color: var(--neutral-900);
}
.btn-secret-copy {
  display: inline-flex;
  align-items: center;
  height: 32px;
  box-sizing: border-box;
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-md);
  background: var(--primary-500);
  color: #fff;
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  flex-shrink: 0;

  &:hover { background: var(--primary-600); }
}

.field-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 1px solid var(--neutral-50);
  padding: var(--space-3) var(--space-2) var(--space-2);

  &.two-col {
    flex-direction: row;
    gap: var(--space-3);

    >div {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
  }

  &.inline {
    flex-direction: row;
    align-items: center;
    gap: 6px;
  }
}

.field-label {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  font-weight: 500;

  .hint {
    font-weight: 400;
    color: var(--neutral-500);
    margin-left: 4px;
  }

  .required-mark {
    color: var(--danger-base);
    margin-left: 2px;
    font-weight: 700;
  }
}

.field-desc {
  display: block;
  margin: 2px 0 0;
  font-size: var(--text-xs);
  font-weight: 400;
  color: var(--neutral-500);
  line-height: 1.5;
}

/* The appearance of `.field` and `textarea.field` comes from the shared classes in main.scss */

.field-mono {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

.error-text {
  font-size: var(--text-xs);
  color: var(--danger-base);
  margin: 2px 0 0;
}

.multibox {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* ── filter builder ── */
.filter-mode {
  display: flex;
  align-items: center;
  gap: 4px;
}

.fm-tab {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  color: var(--neutral-600);
  font-size: var(--text-xxs);
  cursor: pointer;

  &.active {
    background: var(--primary-50);
    border-color: var(--primary-300);
    color: var(--primary-700);
    font-weight: 600;
  }
}

.filter-groups {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: 4px;
}

.filter-group-head {
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  font-weight: 600;
  margin-bottom: 4px;
}

.multibox-all {
  font-size: var(--text-xs);
  color: var(--neutral-700);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.multibox-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

/* 4-column event groups (issue/comment/attachment/release) */
.event-cols {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-3);
}
.event-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.event-col-head {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  padding-bottom: 4px;
  border-bottom: 1px solid var(--neutral-100);
  margin-bottom: 2px;
}
.event-row {
  width: 100%;
  justify-content: flex-start;
}

/* reduce to 2 columns on mobile */
@media (max-width: 768px) {
  .event-cols {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.multi-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  font-size: var(--text-xs);
  cursor: pointer;
  user-select: none;

  input {
    margin: 0;
  }

  &.active {
    background: var(--primary-50);
    border-color: var(--primary-300);
    color: var(--primary-700);
  }

  /* tone per event namespace — distinguish active/inactive both by background colour; avoid clashing with action button palette */
  &.ev-issue {
    background: var(--purple-light);
    color: var(--purple-dark);
    border-color: transparent;
    opacity: 0.65;

    &.active { opacity: 1; border-color: var(--purple-dark); }
  }

  &.ev-comment {
    background: var(--success-light);
    color: var(--success-dark);
    border-color: transparent;
    opacity: 0.65;

    &.active { opacity: 1; border-color: var(--success-dark); }
  }

  &.ev-release {
    background: var(--warning-light);
    color: var(--warning-dark);
    border-color: transparent;
    opacity: 0.65;

    &.active { opacity: 1; border-color: var(--warning-dark); }
  }

  &.ev-attachment {
    background: var(--info-light);
    color: var(--info-dark);
    border-color: transparent;
    opacity: 0.65;

    &.active { opacity: 1; border-color: var(--info-dark); }
  }
}

.multi-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
</style>

<!-- output format guide popup renders to body via Teleport, so global (non-scoped) styles. -->
<style lang="scss">
.format-guide-pop {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 2000;
  width: min(460px, calc(100vw - 32px));
  max-height: min(560px, calc(100vh - 32px));
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg, 0 10px 30px rgba(0, 0, 0, 0.18));
  padding: var(--space-3);
  font-size: var(--text-sm);
  color: var(--neutral-800);
  display: flex;
  flex-direction: column;
  min-height: 0;

  .fg-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--space-2);
    flex-shrink: 0;

    strong {
      font-size: var(--text-sm);
    }
  }

  .fg-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    /* breathing room between scrollbar and content — prevents right-side clipping */
    padding-right: 2px;
  }

  .fg-list {
    margin: 4px 0 0 0;
    padding-left: 18px;
    font-size: var(--text-xs);
    color: var(--neutral-700);
    line-height: 1.6;

    code {
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      padding: 1px 5px;
      background: var(--neutral-50);
      border-radius: var(--radius-sm);
      color: var(--neutral-800);
      margin-right: 4px;
    }
  }

  .fg-close {
    border: none;
    background: transparent;
    color: var(--neutral-500);
    font-size: var(--text-lg);
    line-height: 1;
    cursor: pointer;
    padding: 0 4px;

    &:hover {
      color: var(--neutral-900);
    }
  }

  .fg-intro {
    margin: 0 0 var(--space-3) 0;
    font-size: var(--text-xs);
    color: var(--neutral-600);
    line-height: 1.5;
  }

  .fg-item {
    margin-bottom: var(--space-3);

    &:last-child {
      margin-bottom: 0;
    }
  }

  .fg-item-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
    flex-wrap: wrap;
  }

  .fg-fmt {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    padding: 2px 6px;
    background: var(--purple-light);
    color: var(--purple-dark);
    border-radius: var(--radius-sm);
    font-weight: 600;
  }

  .fg-desc {
    flex: 1 1 auto;
    min-width: 160px;
    color: var(--neutral-600);
    font-size: var(--text-xs);
    line-height: 1.4;
  }

  .fg-copy {
    border: 1px solid var(--neutral-200);
    background: var(--neutral-0);
    color: var(--neutral-700);
    font-size: var(--text-xs);
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    white-space: nowrap;

    &:hover {
      background: var(--neutral-50);
      color: var(--neutral-900);
    }
  }

  .fg-code {
    margin: 0;
    padding: 8px 10px;
    background: var(--neutral-50);
    border: 1px solid var(--neutral-100);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--neutral-800);
    overflow-x: auto;
    white-space: pre;
    line-height: 1.45;

    code {
      font-family: inherit;
      font-size: inherit;
      color: inherit;
      background: transparent;
      padding: 0;
    }
  }
}
</style>
