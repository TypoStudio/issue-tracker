import { actionIcon } from '@/utils/uiIcons'

// Platform marks for the downloads page and the org settings that feed it. Vendor logos are drawn
// inline (filled paths): the icon packs cover app UI, not vendor logos. Types without a vendor mark
// fall back to a stroke icon from the active pack.
export const MAC_MARK =
  'M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.53 4.08zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z'
export const WIN_MARK =
  'M3 5.9 10.2 4.9v6.7H3zM11.2 4.75 21 3.4v8.2h-9.8zM3 12.6h7.2v6.7L3 18.3zM11.2 12.6H21v8.2l-9.8-1.35z'
const ANDROID_MARK =
  'M6 18c0 .55.45 1 1 1h1v3.5c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5V19h2v3.5c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5V19h1c.55 0 1-.45 1-1V8H6v10zM3.5 8C2.67 8 2 8.67 2 9.5v7c0 .83.67 1.5 1.5 1.5S5 17.33 5 16.5v-7C5 8.67 4.33 8 3.5 8zm17 0c-.83 0-1.5.67-1.5 1.5v7c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5v-7c0-.83-.67-1.5-1.5-1.5zm-4.97-5.84 1.3-1.3c.2-.2.2-.51 0-.71-.2-.2-.51-.2-.71 0l-1.48 1.48C13.85 1.23 12.95 1 12 1c-.96 0-1.86.23-2.66.63L7.85.15c-.2-.2-.51-.2-.71 0-.2.2-.2.51 0 .71l1.31 1.31C6.97 3.26 6 5.01 6 7h12c0-1.99-.97-3.75-2.47-4.84zM10 5H9V4h1v1zm5 0h-1V4h1v1z'

// Same whitelist as the server (`orgService.DOWNLOAD_ITEM_TYPES`) — change both together.
export const DOWNLOAD_ITEM_TYPES = ['macos', 'windows', 'ios', 'android', 'linux', 'web', 'other'] as const
export type DownloadItemType = typeof DOWNLOAD_ITEM_TYPES[number]

/** `{ fill }` is a filled vendor path, `{ stroke }` is inner SVG markup for a stroke icon. */
export function platformMark(type: string): { fill: string } | { stroke: string } {
  switch (type) {
    case 'macos':
    case 'ios':
      return { fill: MAC_MARK }
    case 'windows':
      return { fill: WIN_MARK }
    case 'android':
      return { fill: ANDROID_MARK }
    case 'linux':
      return { stroke: actionIcon('code') }
    case 'web':
      return { stroke: actionIcon('globe') }
    default:
      return { stroke: actionIcon('download') }
  }
}
