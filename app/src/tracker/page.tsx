// The app's own feature window, as the base mounts it (`mount('tracker', trackerPage)` in main.tsx).
// Nothing opens it: the app launches into its server windows (brand.json "launch": "servers") and
// the feature is out of the menus (`AppFeature.in_menus`). The base still takes one feature page, so
// this is the smallest one: the product's name. It takes no part in the agent and calls nothing.
import { Heading } from '@astryxdesign/core/Heading'
import type { AppScreen } from '../base/mount'

export const trackerPage: AppScreen = {
  render: () => (
    <main className="page">
      <Heading level={1}>{__BRAND__.productName}</Heading>
    </main>
  ),
}
