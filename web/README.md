# Issue Tracker — Web

The Vue 3 + Vite + TypeScript + Pinia frontend. It talks to `api/` at
`http://localhost:4000/api` in development, or at `VITE_API_URL` in production.

> 한국어: [README.ko.md](./README.ko.md) · Full product and deployment guide:
> [root README](../README.md)

## Highlights

- Views for dashboard, server-paged issue lists and filters, monthly timeline,
  calendar, lazy release cards, team workload, documents, agent work, profile,
  and desktop-app downloads.
- Issues with CRUD, sub-issues, comments, attachments, tags, optimistic updates,
  and a rich editor that converts Jira markup and pasted Markdown.
- Short URLs: `/issue/<CODE>` opens an issue and `/project/<PREFIX>` opens a project.
- Korean/English i18n, stored locale preference, time-zone aware formatting,
  JWT and Google authentication, and per-user `itk_…` API tokens.
- AIW entry points in the floating button, issue view, and quick search; Markdown
  answers, approval-first proposals, and local coding-agent session/job alerts.
- PWA install prompt and responsive mobile layouts.

Views fetch only their own data slice rather than prefetching all issues. See
[CLAUDE.md](../CLAUDE.md) for implementation details.

## Run

```sh
yarn
yarn dev
yarn build
yarn preview
```

`yarn build` runs `vue-tsc --build` followed by the Vite production build.

## Layout

```text
src/
  api/client.ts       # fetch wrapper and global pending-request progress
  stores/             # issue/auth/notification/agentAsk stores and more
  views/              # Dashboard, Issues, Gantt, Releases, Team, Docs, Agents, Downloads, Settings
  components/         # issue, document, agent dialogs, RichEditor, FileAttachments, and more
  i18n/               # Korean/English dictionaries and date/number formatters
  router/index.ts     # routes and short-URL redirects
  utils/jiraMarkup.ts # Jira markup → HTML
```

## Environment

```dotenv
VITE_API_URL=http://localhost:4000/api
```
