// Downloads a plugin — installed or a saved draft — as the same zip the installer takes: a
// `<id>-<version>/` folder with manifest.json and the page files (IST-60). Admin only, like the
// source route it reads.
import { getPluginSource } from '@/api/plugins'
import { zipStore } from '@/utils/zipStore'

export async function downloadPluginBundle(id: string, opts: { draft?: boolean } = {}) {
  const src = await getPluginSource(id, opts)
  const base = `${src.manifest.id}-${src.manifest.version}${opts.draft ? '-draft' : ''}`
  const zip = zipStore([
    { name: `${base}/manifest.json`, body: JSON.stringify(src.manifest, null, 2) + '\n' },
    ...Object.entries(src.pages).map(([file, body]) => ({ name: `${base}/${file}`, body })),
  ])
  const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${base}.zip`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
