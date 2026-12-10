// English text of the guide documents (seedGuideDocs.js holds the Korean ones and the seeding).
//
// Same pages, same keys, same tree; seedGuideDocs picks this set for an English org. Feature names
// follow the en screen labels (web/src/i18n/locales/en.json): Issues, Timeline, Releases,
// Team workload, Documents, Quick search, Triggers, Extensions.

const HOME = `These are **the documents of the Getting started (GUIDE) project**. They collect, by topic, what
you need to know while using the tracker. Pick a page from the document tree on the left, or jump from the list below.

### If you are new
1. **Learn it in 5 minutes** — from creating a project to finishing your first issue
2. **Working with issues** — codes, statuses, classification, links, attachments
3. **Quick search (Cmd+K)** — go anywhere in 3 seconds

### What you will keep coming back to
- **Reading the screens** — dashboard, Timeline, Releases, Team workload, calendar
- **Using Documents** — the feature you are looking at now
- **AI agent** — ask and delegate in plain language, approval first
- **Notifications and automation** — triggers, webhooks, personal notification channels
- **Organizations, teams and permissions** — inviting members and what they can reach
- **API and MCP integration** — connecting external tools
- **Installation and operations** — for whoever runs a self-hosted install

### Make these documents your team's own
- Edit them as you like. Every edit is kept as a version, so you can always go back
- When you no longer need them, delete the whole Getting started project — these documents go with it`;

const QUICKSTART = `The tracker's basic flow has four steps: **project → issue → move the status → check status**.

### 1. Create a project
In Settings > Project settings, set a name and a **prefix** (e.g. \`APP\`). The prefix becomes the front of
every issue code (\`APP-1\`, \`APP-2\` …) and is a nuisance to change later, so keep it short and clear.

### 2. File an issue
**+ New issue** at the top right, or \`> New issue\` in quick search (\`Cmd/Ctrl + K\`).

- A title is enough to file it. The rest can be filled in later
- The body is Markdown — the editor switches between Rich / MD / HTML modes
- Writing \`[[APP-1]]\` makes a link to another issue, and the target issue shows it in reverse

### 3. Fill in assignee and dates
The timeline and dashboard only show something meaningful once assignee, start date and end date are filled in.
At the least, fill in **assignee + end date**.

### 4. Move the status
Click the status chip in the list to move it to **In progress** (\`in_progress\`) → **Done** (\`done\`). The change
history piles up in the activity log by itself, so nothing needs to be recorded by hand.

### 5. See where things stand
- **Dashboard** — counts by priority, status and assignee, issues due soon or overdue
- **Timeline** — issues that have a period, as bars by month
- **Team workload** — how much each member has

### A minimum set of rules to suggest to the team
- An issue with a deadline always gets an **end date**
- An issue others will read says the outcome in its title (\`Fix 500 error on login\` rather than \`Login error\`)
- When stuck, set the status to **Blocked** (\`blocked\`) and leave the reason in a comment`;

const ISSUES = `### Issue codes
- Top-level issue: \`<prefix>-<number>\` (e.g. \`APP-12\`)
- Sub-issue: \`<parent code>-<number>\` (e.g. \`APP-12-1\`)
- Numbers are unique across the organization, and **gaps left by deletes are normal**
- The code is the key to search and links everywhere — type it into quick search to go straight to the issue

### Status and workflow
The default flow is this.

**Triage** (\`triage\`) → **Backlog** (\`backlog\`) → **Planned** (\`planned\`) →
**In progress** (\`in_progress\`) → **In review** (\`review\`) → **Done** (\`done\`)

- When an outside dependency stops the work, **Blocked** (\`blocked\`)
- Status options (name, color, order) can be changed to fit the organization in **Project settings > Status management**
- Statuses are grouped into categories (to do / in progress / done), which the dashboard counts use

### Classification fields
| Field | Values | Used for |
|---|---|---|
| Assignee | More than one allowed | Team workload screen, personal notifications |
| Reporter | The person who filed it | Filters, who can read a confidential project |
| Priority | Urgent · Critical · High · Medium · Low | Dashboard counts, sorting |
| Type | Bug · Feature · Task · Improvement · Research · Subtask · Question | Filters, statistics |
| Tags | Free-form labels | Filters, the tag list screen |

### Sub-issues
Split a big piece of work into sub-issues. Add them right from the parent issue's detail, and turn on
'Sub-issues' in the list to see them together. They can be moved to another parent or detached to the top level later.

### Watchers
**Subscribing** to an issue gets you its change notifications without being an assignee. Make reviewers and
stakeholders watchers rather than assignees — workload is counted by assignee.

### Defer (snooze) and the triage inbox
- **Defer** — put away an issue you do not need to see now; it comes back to the list at the time you set.
  \`deferred:true\` shows only the deferred ones
- **Triage inbox** — collects only unclassified issues (\`triage\`) so assignee and priority can be set in one go.
  Use it as the front door for incoming requests

### Suggestions
Instead of editing directly, **you can leave a "change it like this" as a suggestion**. A suggestion does not
change the issue until it is approved; approving applies it then, and rejecting does nothing.
Every change an AI agent makes comes in only this way.

### Moving to another project
Moving an issue to another project takes its sub-issues along, and codes are reassigned with the target
project's prefix. (\`APP-12\` → \`WEB-30\`)

### Custom fields
When the built-in fields are not enough, add the ones your team needs in **Project settings**.

### Writing the body
- The editor switches between Rich / MD / HTML modes
- **Pasting Markdown as it is** converts it to headings, lists, tables, links and code blocks
- A body with Jira wiki markup (\`h2.\`, \`{code}\`, \`||table||\` and so on) renders when pasted as it is, too

### Issue links
- \`blocks\` — this issue is blocking another
- \`duplicates\` — a duplicate
- \`relates\` — related

\`blocks\` relations are shown separately on the dashboard, so "what is this waiting on" is visible at once.

### Attachments
- Upload by drag and drop on both issues and comments
- Images can be pasted straight into the body (\`Ctrl/Cmd + V\`)
- A file size limit can be set per project

### Comments and mentions
- Comments support one level of replies
- Mention a person with \`@name\` and another issue with \`[[code]]\`
- A mentioned person gets an in-app notification and (if set up) a personal channel notification`;

const PALETTE = `**\`Cmd + K\`** (**\`Ctrl + K\`** on Windows and Linux) opens **Quick search** from anywhere.
The **Quick search** button at the top of the sidebar opens the same window.

Issues · documents · projects · releases · members · menus · commands are found **from one input, all at once**.

### Keys
| Key | Action |
|---|---|
| \`Cmd/Ctrl + K\` | Open / close |
| \`↑\` \`↓\` | Move through results |
| \`Enter\` | Open or run the selected item |
| \`Esc\` | Close |

Opened empty, it shows **recently opened items** and often-used commands and menus first.

### What to type

**Just type a word**
Issues and documents with that word in the title, and projects, releases and members whose name matches, come up by group.

**Type an issue code — \`APP-12\`**
An 'open issue' item appears at the top at once, without waiting for the server. Case does not matter.

**Type digits only — \`12\`**
Issues whose code number ends in exactly \`-12\` come to the top. You can find an issue without knowing the
prefix, when the number is all you remember.

**Start with \`>\` for command mode**
- **New issue**
- **My issues**
- Switch **Light mode / Dark mode**
- **Switch organization** (when you belong to more than one)

**Start with \`d \` to search documents**
Searches documents only, through title and body. Example: \`d release procedure\`

**Start with \`?\` for the AI agent**
Ask in plain language from the same input. Example: \`? sort out the issues due this week that are not done\`.
A sentence of two or more words goes to the agent even without \`?\`. Deleting the prefix with backspace
returns to ordinary search. See the **AI agent** document for details.

### Search syntax (issue filters)
Mixing in \`key:value\` terms opens the **Issues** screen with those conditions.

| Key | Example | Meaning |
|---|---|---|
| \`status\` | \`status:in_progress\` | Status — typed as its key (several with commas) |
| \`assignee\` | \`assignee:me\` | Assignee (\`me\` = myself) |
| \`priority\` | \`priority:urgent\` | Priority — \`urgent\` · \`critical\` · \`high\` · \`medium\` · \`low\` |
| \`type\` | \`type:bug\` | Type |
| \`tag\` | \`tag:onboarding\` | Tag |
| \`release\` | \`release:v1.0\` | Release |
| \`created\` | \`created:>7d\` | Created within the last 7 days |
| \`updated\` | \`updated:<30d\` | Untouched for more than 30 days |
| \`due\` | \`due:<2026-12-31\` | By due date |
| \`blocked\` | \`blocked:true\` | Only blocked ones |
| \`deferred\` | \`deferred:true\` | Only deferred (snoozed) ones |

- Dates are relative values such as \`7d\` \`12h\` \`30m\`, or the form \`2026-01-31\`
- \`>\` means after that point (= recent), \`<\` means before it (= old)
- A word that matches no key is treated as a keyword and searched along with the rest

**Combinations used often**
- \`assignee:me status:in_progress\` — what I am holding right now
- \`priority:urgent,critical blocked:true\` — urgent and stuck
- \`updated:<30d status:in_progress\` — marked in progress but not moved for a month

### Notes
- Search is cut on the server to **what I can access** — issues and documents outside my permissions do not come up
- Recent items are stored in this browser only (up to 8)
- The header filters of the Issues screen and quick search use the same conditions — open with quick search, then narrow further on the screen`;

const SCREENS = `These screens show the same issue data in different ways for different purposes.

### Issues
- Project tabs + header filters (status, assignee, type, priority, tag, period)
- Sorting and paging are done on the server, so it does not slow down with many issues
- Click a row for a preview on the right, click once more for the full screen
- The preview panel's width is adjusted by dragging and remembered
- Share the address of a filtered view as it is and the other person sees the same screen

### Dashboard
- Totals / counts by priority, status and assignee
- Issues **due soon or overdue**, and recent activity
- Click a number to go to the list for that condition

### Timeline
- Issues with a start and end date shown as period bars by month
- Issues with no period do not appear — fill in the dates to manage a schedule

### Releases
- Groups issues into a release to see progress and remaining work
- Turn on read-only public access per release to share release notes outside

### Team workload
- What each member is assigned and how much
- Click a member to see only that person's issues

### Calendar / My profile
- The calendar lays issues out by month on their due date
- The profile collects the issues I am assigned to, reported or took part in, and the documents I wrote

### Documents
- Keeps long-lived information (rules, procedures, design notes) as documents — the screen you are looking at now

### Agents
- Collects the progress and results of work given to the AI agent, and the suggestions waiting for approval`;

const DOCS_GUIDE = `This is the feature you are looking at now. Information that lasts too long for an issue — rules,
procedures, design notes — is kept as documents.

### Where documents live
Documents are divided by **project**.
- **Org docs** — documents shared by the whole organization
- **Project documents** — documents that belong to a project (like these)

The selector at the top of the screen switches between **All docs** (every project you can see) · Org docs · a single project.
The project list in the sidebar also turns to document mode on the Documents screen: it shows the number of
documents per project, and clicking one goes to that project's documents.

### Document tree
- Documents can have a hierarchy (child documents under a parent)
- **Drag** in the list to reorder, and **drop on the middle of another row to make it that document's child**
- Changing the project on the edit screen moves the document, with its subtree, to that project

### Visibility
| Scope | Who can see it |
|---|---|
| Whole org | Every member of the organization |
| Specific team | Members of the chosen teams (more than one allowed) |
| Only me | The author and admins |

### Version history and restore
Every time the title or body changes, the previous content is kept as a snapshot. In the document's
**Version history**, check the content with **Compare with current** and bring it back with **Restore this version**.

### Linking documents
Link another document in the body and **backlinks** (the list of documents pointing at this one) build up
on the linked document by themselves. There is no need to track where a document is referenced.

### Document codes and sharing
- Every document gets a code such as \`GUIDE-1\` (project documents use the project prefix)
- The share address is \`/<org>/docs/<code>\` — the code still reaches the document after it is moved

### Reading and writing
- The body is Markdown, with pasted images and file attachments (10 per document)
- Under the document there are **Did this document help you?** like/dislike and **comments**
- Comments take \`@name\` mentions and attachments too — a mention sends a notification
- The list can be exported as CSV with the current filter and sort as they are

### Search
- In quick search (\`Cmd/Ctrl + K\`), prefix \`d \` to search documents only
- Typing just a word also brings up documents alongside issues`;

const AUTOMATION = `This is the part that saves people from having to remember every time.

### Ways to get notified
- **In-app inbox** — changes to issues you are assigned to, reported or watch, mentions, comments, completed releases
- **Email** — switched on and off in the profile settings
- **Personal channel** — straight to you by Google Chat / Slack DM / Chatto
- **Personal webhook** — register a URL on your account and events that concern you are sent there
- Which events you get is chosen item by item in Profile > **Notify me about**

### Triggers
In Settings > Triggers, make **event → condition → action** rules.

- Event: issue created, status changed, assignee changed, comment and so on
- Condition: narrow by project, priority, type, tag and so on
- Action: send a channel notification, change the status and so on

Examples
- When an **Urgent** (\`urgent\`) issue is created, send a card to the team channel
- When it changes to **In review** (\`review\`), notify the reviewers' channel
- When a certain tag is added, assign someone automatically

Delivery is either a **webhook** (Google Chat · Slack · Discord · your own webhook) or **email**.
For email, recipients, cc, sender address, subject and body (HTML/text) are set per trigger, and variables
such as \`{{code}}\` \`{{title}}\` \`{{link}}\` in the subject and body are replaced with the values at send time.
A trigger can target all projects or one project, and **Test fire** checks that it really arrives before you
save. Requests carry a secret signature and a **delivery history** is kept, so "why didn't it arrive" can be
traced.

### Project webhooks
Register an external URL per project and issue changes are sent as JSON. Used to connect in-house systems.
Events sent: issue created, updated, deleted, comment added, release completed, issue linked, unlinked,
unblocked, attachment added, deleted. Verify the signature on the receiving side to keep forgeries out.

### Language
The language of a notification is decided in the order **the recipient's personal setting > the organization
setting**. Notifications that go to a channel have no personal setting, so they use the organization language.`;

const ORG = `### Organizations
All data (teams, projects, issues, documents, settings, notifications) is isolated per **organization**. If you
belong to more than one, switch with the organization switcher in the sidebar or quick search (\`> Switch organization\`).

### Permissions
| Grade | What it can do |
|---|---|
| \`master\` | Running the organization — settings, members, projects |
| \`leader\` | The teams and projects they belong to |
| \`user\` | Assigned projects |
| \`owner\` | Organization info, address (slug), member roles (an organization role; the last owner cannot be demoted) |
| \`platform_admin\` | The whole installation — creating, archiving and deleting organizations |

Grades are given **per organization**. A master in organization A can be an ordinary member in B.
Joining another organization makes you a \`user\` until someone sets otherwise — grades do not carry across organizations.

### Projects you can see
The union of **the projects your team has + the projects assigned to you individually**. Issues outside that
range do not appear anywhere — lists, search or statistics. master and platform_admin are not limited.

### Inviting members
There are three ways in **User management**.
- Send an invitation by email
- Share the organization sign-up link (\`/<org>/signup\`) — people sign up themselves
- Add a user who is already in another organization as a member (owner)

After signing up, an admin's **approval** is needed before the person can sign in.

### Per-organization profile
Display name, color and avatar can be **different in each organization**. When not set, the global profile is used.

### Removing a member = archiving, not deleting
'Deleting' a member **does not erase** the issues, comments and activity records that person made. The
membership becomes archived (withdrawn) and drops out of sign-in and the assignee picker only.

- The assignee's name keeps showing as usual (marked "Withdrawn member")
- It can be undone in **Organization > Members > Archived**
- Only an account with no trace of work at all can be deleted for good

### Confidential projects
Marking a project confidential lets only the author, team leaders and admins see the issues in it.
Issues outside your permissions are not exposed anywhere — lists, search or statistics.

### Public access (read-only)
Turn on 'Public access' when editing a project and anyone can read that project's issues without signing
in. The share address is \`/<org>/<PREFIX>\`. Visitors who are not signed in do not see the write UI.

### Audit log
Administrative events such as sign-ins and changes to users, organizations, projects, teams and settings
are recorded with the actor, IP and browser. It is isolated per organization, so other organizations' events
are not visible, and it can be exported as CSV when needed (up to 1,000 rows at a time).

### Managing the organization
- The owner can change the organization address (slug), and the old address forwards to the new one for a while
- **Archiving** an organization can be undone; **permanent deletion** erases all of that organization's data (it cannot be undone)
- Projects are archived (reversible) and then permanently deleted in the same way

### Extensions
- In **Organization > Extensions** (owner, admin), install a bundle of HTML pages as an extension and choose who uses
  it (teams, users) and its target projects. Those people get a menu in the sidebar's **Extensions** section
- An extension page runs inside a locked window and can create and read issues only in the target projects chosen for it
- An extension uploaded by an agent arrives in a pending state and is turned on only after an admin checks its permissions and approves it`;

const INTEGRATION = `### Personal API tokens
Issue a token of the form \`itk_...\` in Profile > API tokens.

- **The raw token is shown only once, right after it is issued** — copy it then
- Expiry is 30 days, 90 days, 1 year, never, or a date you set
- **Permissions (scopes) can be limited** — read/write/delete issues, write comments, write suggestions,
  manage webhooks, agents and settings. Delete is archive (soft) by default; permanent deletion needs its own scope
- Usage: the \`Authorization: Bearer itk_...\` header
- For automation only, create a **bot (agent) account** instead of using a person's — it is told apart in the activity log

\`\`\`bash
curl -H "Authorization: Bearer itk_xxx" \\
     -H "X-Org-Id: <org id>" \\
     https://<host>/api/manage/issues/search?keyword=login
\`\`\`

### REST API
The full reference is at \`/api/docs\` (OpenAPI). Nearly everything done on screen — issue CRUD, search,
comments, attachments, releases, documents — can be done through the API.

### MCP (AI agent integration)
Connect the MCP HTTP endpoint and an AI client works with the tracker directly.

- Read, search, create and update issues
- Write comments
- Attach files
- Create, update and read documents, and comment on them

Issues and projects can be read as **resources**, and **prompts** such as triage, release notes and thread
summaries come with it. A request like "sort out the bugs filed yesterday and assign them" can be handled
in place of a person.

> The agent built into the tracker is separate — see the **AI agent** document.
> Calls have a per-minute limit, and the monthly call count is shown on the admin screen.

### Webhooks
Per-project webhooks push issue changes into external systems. Verify the signature on the receiving
side to keep forgeries out.`;

const ADMIN = `A summary for whoever runs a self-hosted install. For details, see \`README.md\` in the repository.

### Installation
\`\`\`bash
cp .env.example .env
docker compose up --build
\`\`\`
web · api · database · storage · mail all come up at once. The \`init\` container creates the tables and
buckets it needs on the first boot.

| Address | Purpose |
|---|---|
| \`localhost:5173\` | Web screen |
| \`localhost:4000/api\` | API (\`/api/docs\` is the Swagger UI) |
| \`localhost:9001\` | Object storage console |
| \`localhost:8025\` | Sent mail viewer (Mailpit) |

### Choosing a database
- Default: DynamoDB (DynamoDB Local when run locally)
- PostgreSQL: \`DB_BACKEND=postgres docker compose --profile postgres up --build\`
  — the schema is migrated automatically at boot

### What to back up
| Target | Content |
|---|---|
| Database | All issues, organizations, users and documents |
| Object storage | Attachments |
| JWT secret | Changing it signs every user out |

### Operating notes
- The first person to sign up becomes the installation admin (\`master\` + \`owner\` + \`platform_admin\`); later sign-ups need approval
- Mail (invitations, password reset) is sent only when SMTP or SES is configured
- Google and Slack sign-in appear on the sign-in screen only when their client information is configured
- The attachment size is set per project, within the installation-wide limit (50MB by default)
- The download link of the desktop app (Simple Issue Tracker) is registered by the organization owner in **Organization**
- The API reference is at \`/api/docs\`, the health check at \`/health\`
- This Getting started project can be deleted as a whole once the team is comfortable

### (Optional) AWS deployment
For managed hosting, the repository's deploy script sets up Lambda · API Gateway · CloudFront · S3 ·
DynamoDB in one go. Not needed for self-hosting.`;

// The agent install section in English. First shipped alongside version 2 of the Korean text
// (AGENT_INSTALL in seedGuideDocs.js). When either text changes, the version goes up for both, and
// the English copies shipped so far need a list like AGENT_INSTALL_SHIPPED to be refreshed from.
const AGENT_INSTALL_EN = `### Installing an agent
If **Auto-detect** shows nothing, this computer has no AI agent yet. Install one from the list below, then press
the refresh button in **Auto-detect**. The tracker does not install or run anything for you.

- **Claude Code** — [Install guide](https://code.claude.com/docs/en/setup)
- **OpenAI Codex CLI** — [Install guide](https://learn.chatgpt.com/docs/codex/cli). With Node.js, \`npm install -g @openai/codex\` installs it too
- **Antigravity (\`agy\`)** — [Install guide](https://antigravity.google/docs/getting-started/)
- **Ollama** — runs on this computer with no account. [Download](https://ollama.com/download)

Claude Code, Antigravity and Ollama have a different install command on each operating system, so they are linked.

Other supported agents.

**CLI agents**

- **Cursor CLI** — Cursor's terminal coding agent. Needs a Cursor account. [Install guide](https://cursor.com/docs/cli/installation)
- **Aider** — a terminal AI pair programming tool. Needs an API key for the LLM service you use. [Install guide](https://aider.chat/docs/install.html)
- **Kiro CLI** (formerly Amazon Q Developer CLI) — AWS's terminal AI agent. Needs a Kiro account. [Install guide](https://kiro.dev/docs/getting-started/installation/)
- **goose** — an open-source general-purpose AI agent. Needs the LLM service you use to be configured. [Install guide](https://goose-docs.ai/docs/getting-started/installation)
- **gptme** — a personal AI agent for the terminal. It can also use only this computer's models through Ollama. On Windows it runs in WSL. [Install guide](https://gptme.org/docs/getting-started.html)
- **OpenHands CLI** — no longer maintained by its developer. [Install guide](https://docs.openhands.dev/openhands/usage/cli/installation)
- **Continue CLI** — its repository became read-only and it is no longer maintained. [Install guide](https://docs.continue.dev/cli/quickstart)

**Local LLM servers** — run on this computer with no account. Auto-detect finds them only while the server is running.

- **LM Studio** — a local LLM desktop app. The server has to be turned on in the app. [Download](https://lmstudio.ai/download)
- **llama.cpp** (\`llama-server\`) — a C/C++ local inference engine and server. [Install guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md)
- **Jan** — an open-source local AI desktop app. The local API server has to be turned on in its settings. [API server guide](https://docs.jan.ai/desktop/api-server)
- **LocalAI** — an OpenAI-compatible local AI server. [Install guide](https://localai.io/docs/installation/)
- **vLLM** — a high-throughput LLM serving engine (mostly Linux with a GPU). [Quickstart](https://docs.vllm.ai/en/latest/getting_started/quickstart/)
- **llamafile** — an LLM that runs from a single executable. [GitHub](https://github.com/mozilla-ai/llamafile)
- **KoboldCpp** — a GGUF inference server that runs from a single executable. [Guide](https://github.com/LostRuins/koboldcpp/wiki)
- **MLX LM** — an MLX-based tool for running LLMs on Apple silicon Macs. [GitHub](https://github.com/ml-explore/mlx-lm)
- **TextGen** (formerly text-generation-webui) — a local LLM desktop app. The API has to be turned on (\`--api\`). [GitHub](https://github.com/oobabooga/textgen)`;

const AGENT = `Inside the tracker you can ask in plain language and hand over repeated work. There is one core rule —
**no data changes before a person approves.**

### Where to open it
- The **agent button** at the bottom right of the screen
- The agent entry point on an issue screen (the issue you are looking at is passed along as context)
- Quick search (\`Cmd/Ctrl + K\`) with a \`?\` prefix — \`? issues due this week that are not done\`

If no AI model is configured on the server, these entry points do not appear.

### What you can ask
- Summaries of issues, projects and the organization, weekly reports
- Search by meaning — finding similar and related issues
- Risk and blocker checks, help with triage
- Suggestions to split an issue, create issues or change fields

### Safety boundary
1. **Context and permissions** — the current screen, project and issue, plus the active organization and **my
   permissions**. Data outside the active organization is not searched
2. **Read-only by default** — it may suggest moving to a screen or filter, but a person has to accept the move
3. **Changes only as suggestions** — even after writing is explicitly allowed, the agent only does a trial run and
   **saves the result as a suggestion with a preview**. The model is given no real write path
4. **A person decides and a record is kept** — approving applies the saved suggestion exactly as it is, and
   rejecting applies nothing. The actor in the activity log is **the person who approved**, and undo is previewed first too

Tools that can send data out of the tracker are classified separately on the permissions screen and need their own approval.

### Run history
A request that only read is kept as a run too — plan, tools called, results, errors, usage.
The **Agents** screen collects past runs and the suggestions waiting for approval.

### Scheduled checks
A scheduled check runs read-only and can fire risk-detected and report-ready triggers.
They are delivered like ordinary triggers — see the **Notifications and automation** document.

### The desktop app Simple Issue Tracker (optional)
To run coding agents in a local checkout, use the desktop app **Simple Issue Tracker** (**optional**,
macOS and Windows). Enter this server's address in the app and sign in with the same account in the app's tab; that
window connects to this computer's agent without pairing, and finished work and approval requests appear on the
web screen. In an ordinary browser, pair once with **Connect this computer** to use the same agent. The download
link is registered by the organization owner in **Organization**.

${AGENT_INSTALL_EN}`;

// Same keys, parents and order as GUIDE_DOCS.
const GUIDE_DOCS_EN = [
  { key: "home", title: "User manual", tags: ["guide"], summary: "Contents of the Getting started project's documents. Leads to the how-to pages by topic.", body: HOME },
  { key: "quickstart", parent: "home", title: "Learn it in 5 minutes", tags: ["guide", "quickstart"], summary: "From creating a project to finishing the first issue: the four steps of the basic flow.", body: QUICKSTART },
  { key: "issues", parent: "home", title: "Working with issues", tags: ["guide", "issues"], summary: "Issue codes, status flow, classification fields, sub-issues, links, attachments, comments.", body: ISSUES },
  { key: "palette", parent: "home", title: "Quick search (Cmd+K)", tags: ["guide", "search"], summary: "How to use Cmd/Ctrl+K quick search, and the whole search syntax such as status: and assignee:.", body: PALETTE },
  { key: "screens", parent: "home", title: "Reading the screens", tags: ["guide", "dashboard"], summary: "The question each screen answers: Issues, dashboard, Timeline, Releases, Team workload, calendar.", body: SCREENS },
  { key: "docs", parent: "home", title: "Using Documents", tags: ["guide", "documents"], summary: "Where documents live, the document tree, visibility, version history, backlinks, document codes.", body: DOCS_GUIDE },
  { key: "agent", parent: "home", title: "AI agent", tags: ["guide", "ai", "agent"], summary: "Ask and delegate in plain language — entry points, what it can do, the approval-first safety boundary, run history.", body: AGENT },
  { key: "automation", parent: "home", title: "Notifications and automation", tags: ["guide", "notifications", "automation"], summary: "In-app, email and personal channel notifications, and cutting repeated work with triggers.", body: AUTOMATION },
  { key: "org", parent: "home", title: "Organizations, teams and permissions", tags: ["guide", "permissions"], summary: "Organization isolation, permissions by grade, inviting and archiving members, confidential projects, public access.", body: ORG },
  { key: "integration", parent: "home", title: "API and MCP integration", tags: ["guide", "api", "mcp"], summary: "Issuing a personal API token and connecting external tools through REST, MCP and webhooks.", body: INTEGRATION },
  { key: "admin", parent: "home", title: "Installation and operations", tags: ["guide", "operations"], summary: "A self-hosting summary: Docker install, choosing a database, what to back up.", body: ADMIN },
];

module.exports = { GUIDE_DOCS_EN, AGENT_INSTALL_EN };
