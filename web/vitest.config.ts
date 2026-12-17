import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Only so the `relay-*` component tests can import an SFC. No UnoCSS and no devtools: the
  // assertions are about rendered structure and text, not about the classes a utility generates.
  plugins: [vue()],
  // The same `@` the app uses, so a test imports a module by the name the module is imported by
  // everywhere else.
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    // D7: Vitest exists in this package only to run the relay crypto vectors against the
    // browser implementation. Keep the glob scoped -- it is not a general component test setup.
    // RLY-2-9 adds the transport built on top of that crypto; same scope, one directory over.
    // RLY-2-10 adds the component side of the same feature: the dialogs mounted against a relay
    // target. Still a narrow glob -- `relay-*` only, so this does not become a component suite by
    // accident. Those files declare `happy-dom` in their own docblock; the default stays node.
    // Every `src/**/*.test.ts` must match an entry here: `scripts/check-vitest-include.mjs` runs
    // before `yarn test` and fails on a test file that would otherwise be silently skipped (IST-3).
    include: [
      'src/agent/relay/**/*.test.ts',
      'src/agent/transport/**/*.test.ts',
      'src/components/__tests__/relay-*.test.ts',
      // RLY-4-5 adds the target/share stores, which are relay state rather than app state. Same
      // `relay-*` rule as the component glob above, so this stays a relay suite and does not become
      // a store suite by accident.
      'src/stores/__tests__/relay-*.test.ts',
      // RLY-5-68 adds a view: 에이전트 관리 is where a relay conversation is listed, and the rule that
      // decides which rows it shows lives in the view rather than in any store. Same `relay-*` rule.
      'src/views/__tests__/relay-*.test.ts',
      // RLY-5-92: the one shared mapper every relay screen shows its failures through. Same
      // `relay-*` rule, so this stays a relay suite.
      'src/utils/__tests__/relay-*.test.ts',
      // IST-8: the popup stacking order. Not a relay suite — named on its own so the relay globs
      // above keep meaning what they say.
      'src/utils/__tests__/modalStack.test.ts',
      // IST-25: issue-code links in the agent dialogs. Named on its own for the same reason.
      'src/utils/__tests__/issueCodeLinks.test.ts',
      // IST-106: popups pulled back inside the window on resize.
      'src/directives/__tests__/dragHandleFit.test.ts',
      'src/directives/__tests__/edgeResize.test.ts',
      // IST-33: the Git graph popup's lane layout. Named on its own for the same reason.
      'src/utils/__tests__/gitGraph.test.ts',
      // IST-50: agent session start/end reports for the issue history. Named on its own as well.
      'src/utils/__tests__/agentSessionReport.test.ts',
      // IST-115-1: the orchestration board's lane rules.
      'src/utils/__tests__/agentBoard.test.ts',
      // IST-115-2: the next-step instruction per lane.
      'src/utils/__tests__/agentNextStep.test.ts',
      // Agent connect guide: the addresses and commands shown beside a freshly issued token.
      'src/utils/__tests__/agentConnect.test.ts',
      // IST-115-4: 이슈관리's status change as a shared component.
      'src/components/__tests__/issueStatusMenu.test.ts',
      // Quick chat slash commands: the pure parser. Named on its own as well.
      'src/utils/__tests__/quickChatSlash.test.ts',
      // IST-56: org-managed extra entries on the downloads page. Named on its own as well.
      'src/views/__tests__/download-items.test.ts',
      'src/stores/__tests__/org-choice-per-user.test.ts',
      // IST-60: the plugin host bridge (permission/scope limits) and srcdoc injection.
      'src/plugins-host/__tests__/*.test.ts',
      'src/utils/__tests__/zipStore.test.ts',
      'src/utils/__tests__/zipRead.test.ts',
      // IST-89-1: the `.itk` archive reader, the only place zip-slip and zip bombs can be stopped.
      'src/utils/__tests__/itkArchive.test.ts',
      'src/utils/__tests__/itkValidate.test.ts',
      'src/utils/__tests__/itkTransfer.test.ts',
      'src/utils/__tests__/issuePrint.test.ts',
      'src/components/__tests__/IssueExportModal.test.ts',
      'src/components/__tests__/IssueImportModal.test.ts',
      // IST-89-2: moving a whole project.
      'src/utils/__tests__/itkProject.test.ts',
      'src/utils/__tests__/sha256.test.ts',
      'src/utils/__tests__/csv.test.ts',
      'src/utils/__tests__/itkDocs.test.ts',
      'src/components/__tests__/DocsExportModal.test.ts',
      'src/components/__tests__/DocsImportModal.test.ts',
      'src/components/__tests__/ProjectExportModal.test.ts',
      'src/components/__tests__/ProjectImportModal.test.ts',
      'src/composables/__tests__/useBusy.test.ts',
      // IST-87: a site widget's request and the approval it has to pass. Named on its own as well.
      'src/stores/__tests__/widgetRequest.test.ts',
      'src/components/__tests__/widgetRequestModal.test.ts',
      // IST-89-5: moving a whole org.
      'src/utils/__tests__/itkOrg.test.ts',
      'src/components/__tests__/OrgImportModal.test.ts',
      // IST-89: round trips against running servers. Skipped unless ITK_LIVE_TARGET is set.
      'src/utils/__tests__/itkLive.test.ts',
      // IST-86-5: the Standalone guard that bounced between '/' and /login.
      'src/router/__tests__/standaloneGuard.test.ts',
      // IST-105: copy buttons on code blocks in the agent dialogs. Named on its own as well.
      'src/utils/__tests__/codeCopy.test.ts',
      // IST-3: the settings menu shared by the sidebar panel and App.vue's Settings button.
      'src/utils/__tests__/settingsMenu.test.ts',
      // IST-3: recognising the ops "assigned to me" trigger condition in its stored shape.
      'src/utils/__tests__/assignedWorkFilter.test.ts',
      // The reload a window does when a newer build has replaced the chunks it was opened on.
      'src/utils/__tests__/preloadReload.test.ts',
      // Which surface a conversation with no issue opens in: 빠른 검색 or the work dialog.
      'src/utils/__tests__/agentSessionKind.test.ts',
      // The Japanese catalogue matches the English one (keys, placeholders, plural segments).
      'src/i18n/ja.test.ts',
    ],
    // Node's WebCrypto is the same API surface as the browser's. Browser-only behaviour
    // (non-extractable key persistence in IndexedDB) is checked by hand per
    // docs/relay-browser-support.md; fake-indexeddb stands in for it here.
    environment: 'node',
  },
})
