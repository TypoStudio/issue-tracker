// The loader ↔ panel message contract.
//
// The loader runs on the customer's page; the panel runs in an iframe on the tracker origin. Every
// message carries `it: 1` so unrelated postMessage traffic on a busy admin page is ignored, and both
// sides check `event.origin` before acting on anything.

export const WIDGET_MESSAGE_TAG = 1

export type LoaderToPanel =
  /** Handshake. The panel renders nothing until it has this and the server confirms the origin. */
  | {
      it: 1
      type: 'hello'
      payload: {
        key: string
        hostOrigin: string
        desktop: boolean
        /**
         * Whether an agent context hand-off is possible at all (RLY-3-9): the desktop shell's
         * bridge, or the `sitk://draft` deep link. Separate from `desktop` because the two
         * answer different questions — one is "which shell is this", the other is "is the button
         * worth drawing".
         */
        agent: boolean
      }
    }
  /** Page context, resent whenever a single-page app navigates. */
  | { it: 1; type: 'context'; payload: PageContext }
  /** A freshly taken screenshot, or null when capture failed. */
  | { it: 1; type: 'screenshot'; payload: { blob: Blob | null; failed: boolean } }
  /** The user pressed Escape during a region select; nothing was captured and nothing changed. */
  | { it: 1; type: 'capture-cancelled'; payload?: undefined }
  | { it: 1; type: 'open'; payload?: undefined }
  | { it: 1; type: 'close'; payload?: undefined }

export type PanelToLoader =
  | { it: 1; type: 'ready'; payload: { version: string } }
  /** Panel content height, so the host can size the iframe to it. */
  | { it: 1; type: 'resize'; payload: { height: number } }
  /** Take the screenshot again with the panel hidden. `region` puts the host page into drag-select. */
  | { it: 1; type: 'recapture'; payload: { mode: 'full' | 'region' } }
  | { it: 1; type: 'badge'; payload: { count: number; dot: boolean } }
  /** Take over the window, or give it back. Marking up a screenshot needs the room. */
  | { it: 1; type: 'expand'; payload: { on: boolean } }
  /** Ask for the local agent with this context — the desktop bridge or the relay deep link. */
  | { it: 1; type: 'open-agent'; payload: { issueCode?: string; selection?: string } }
  | { it: 1; type: 'close'; payload?: undefined }

export interface PageContext {
  url: string
  title: string
  viewport: string
  ua: string
  /** Anything the host page added through `ItWidget.setContext()`. */
  extra?: Record<string, string>
}

export function isWidgetMessage(data: unknown): data is { it: 1; type: string; payload?: unknown } {
  return !!data && typeof data === 'object' && (data as { it?: unknown }).it === WIDGET_MESSAGE_TAG
    && typeof (data as { type?: unknown }).type === 'string'
}
