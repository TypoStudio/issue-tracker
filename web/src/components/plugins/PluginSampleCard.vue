<template>
  <section class="card">
    <header class="card-head">
      <h2 class="card-title">{{ t('views.plugins.sample.title') }}</h2>
      <div class="flex items-center gap-2">
        <button class="btn btn-primary btn-sm" type="button" @click="downloadAll">{{ t('views.plugins.sample.downloadAll') }}</button>
      </div>
    </header>
    <p class="card-desc">{{ t('views.plugins.sample.desc') }}</p>

    <div class="sample-files">
      <button v-for="f in FILES" :key="f.name" type="button" class="btn btn-ghost btn-sm" @click="download(f)">⬇ {{ f.name }}</button>
    </div>

    <h3 class="sample-h">{{ t('views.plugins.sample.formatTitle') }}</h3>
    <table class="sample-table">
      <tbody>
        <tr v-for="row in FIELDS" :key="row.key">
          <td class="mono">{{ row.label }}</td>
          <td>{{ t(`views.plugins.sample.fields.${row.key}`) }}</td>
        </tr>
      </tbody>
    </table>

    <h3 class="sample-h">{{ t('views.plugins.sample.exampleTitle') }}</h3>
    <pre class="sample-pre">{{ manifestRaw }}</pre>
    <p class="sample-note">{{ t('views.plugins.sample.rules') }}</p>
  </section>
</template>

<script setup lang="ts">
// Sample bundle + manifest format for the plugin admin screen. The sample files are bundled as
// strings and downloaded as Blobs — never served as URLs from the app origin, where a page would
// run with the user's session.
import { useI18n } from 'vue-i18n'
import { zipStore } from '@/utils/zipStore'
import manifestRaw from '@/plugins-host/samples/design-request/manifest.json?raw'
import formRaw from '@/plugins-host/samples/design-request/form.html?raw'

const { t } = useI18n()

type SampleFile = { name: string; body: string; type: string }
const FILES: SampleFile[] = [
  { name: 'manifest.json', body: manifestRaw, type: 'application/json' },
  { name: 'form.html', body: formRaw, type: 'text/html' },
]

const FIELDS = [
  { label: 'id', key: 'id' },
  { label: 'name', key: 'name' },
  { label: 'version', key: 'version' },
  { label: 'pages[].key', key: 'pageKey' },
  { label: 'pages[].title', key: 'pageTitle' },
  { label: 'pages[].file', key: 'pageFile' },
  { label: 'pages[].menu', key: 'pageMenu' },
  { label: 'permissions', key: 'permissions' },
  { label: 'updateFields', key: 'updateFields' },
  { label: 'issueBadges', key: 'issueBadges' },
]

function download(f: SampleFile, bytes?: Uint8Array<ArrayBuffer>) {
  const url = URL.createObjectURL(new Blob([bytes ?? f.body], { type: f.type }))
  const a = document.createElement('a')
  a.href = url
  a.download = f.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// One zip holding a `design-request/` folder — unzip it and pick that folder in the installer.
function downloadAll() {
  const zip = zipStore(FILES.map((f) => ({ name: `design-request/${f.name}`, body: f.body })))
  download({ name: 'design-request.zip', body: '', type: 'application/zip' }, zip)
}
</script>

<style scoped lang="scss">
.sample-files {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: var(--space-3);
}
.sample-h {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-800);
  margin: var(--space-3) 0 var(--space-2);
}
.sample-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-xs);
  td {
    border-bottom: 1px solid var(--neutral-100);
    padding: 5px 8px;
    vertical-align: top;
    color: var(--neutral-700);
  }
  td.mono {
    width: 140px;
    white-space: nowrap;
    font-family: var(--font-mono, monospace);
    color: var(--neutral-900);
  }
}
.sample-pre {
  margin: 0;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  font-family: var(--font-mono, monospace);
  font-size: var(--text-xs);
  overflow-x: auto;
}
.sample-note {
  margin: var(--space-2) 0 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
</style>
