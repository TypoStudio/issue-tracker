// Reading a picked plugin bundle (folder or zip) into { manifest, pages } — no network, no app state.
import type { PluginBundle, PluginManifest } from '@/api/plugins'

/** One file of a bundle, from a folder pick or a zip: its path and a way to read it as text. */
export interface BundleSource {
  path: string
  text: () => Promise<string>
}

/**
 * Turns picked files into a bundle. The bundle root is the folder holding `manifest.json` (the
 * shallowest one), so a folder pick, a zip with a top-level folder and a zip without one all work.
 * Page paths are relative to that root, which is what manifest.pages[].file refers to. Hidden files
 * and dot-folders (.DS_Store, .git) and macOS zip metadata (__MACOSX) are never part of a bundle.
 */
export async function readBundleSources(sources: BundleSource[]): Promise<PluginBundle> {
  const list = sources.filter((f) => !f.path.split('/').some((seg) => seg.startsWith('.') || seg === '__MACOSX'))
  const depth = (p: string) => p.split('/').length
  const manifests = list.filter((f) => /(^|\/)manifest\.json$/i.test(f.path)).sort((a, b) => depth(a.path) - depth(b.path))
  const manifestFile = manifests[0]
  if (!manifestFile) throw new Error('MANIFEST_MISSING')
  const root = manifestFile.path.slice(0, manifestFile.path.length - 'manifest.json'.length)
  let manifest: PluginManifest
  try {
    manifest = JSON.parse(await manifestFile.text())
  } catch {
    throw new Error('MANIFEST_INVALID')
  }
  const pages: Record<string, string> = {}
  for (const f of list) {
    if (f.path.startsWith(root) && /\.html?$/i.test(f.path)) pages[f.path.slice(root.length)] = await f.text()
  }
  return { manifest, pages }
}

/** Files from a folder pick (`webkitdirectory`) or a plain multi-file pick. */
export function readBundleFiles(files: FileList | File[]): Promise<PluginBundle> {
  return readBundleSources(Array.from(files).map((f) => ({
    path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
    text: () => f.text(),
  })))
}

/** A .zip of the plugin folder (with or without the folder itself at the top). */
export async function readBundleZip(file: Blob): Promise<PluginBundle> {
  const { readZip } = await import('@/utils/zipRead')
  let entries
  try {
    entries = await readZip(file)
  } catch {
    throw new Error('ZIP_INVALID')
  }
  const dec = new TextDecoder()
  return readBundleSources(entries.map((e) => ({ path: e.path, text: async () => dec.decode(e.bytes) })))
}
