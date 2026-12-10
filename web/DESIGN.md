# Design System Inspired by Simple Issue Tracker

> Category: Productivity & SaaS
> Internal issue tracker. Cobalt-blue accent on a soft cool-gray canvas, with a deep navy sidebar and Pretendard/Outfit type pairing.

## 1. Visual Theme & Atmosphere

The Issue Tracker reads as a calm, professional cockpit: a soft cool-gray workspace (`#f8f9fb → #eef2f8` gradient with a faint cobalt halo at the top-left) sits beside a deep navy sidebar (`#1a1d24 → #212735`) lit by a radial cobalt glow. The split is intentional — the sidebar carries identity and navigation in dark, the workspace carries content in light, and a single cobalt brand color (`#336dfc`) bridges the two through buttons, links, focus rings, and the top progress bar. Dark mode mirrors the same palette inverted around `#12151c → #181c28`, keeping the cobalt accent at the center.

Typography pairs three families with clear roles: **Outfit** as a geometric display face for headlines, brand wordmarks, and avatar initials; **Pretendard** as the body face for everything Korean and Latin in the UI (the product is bilingual but Korean-first); **JetBrains Mono** for issue codes (`PROJ-123`), version strings, and counts. Body text holds at 14px (`0.875rem`) with 1.5 line-height on a `--neutral-900` (`#2a2e38`) ink — readable but not heavy. Headlines run light: page titles are 2rem Outfit on `--neutral-950`, sub-titles drop to `--neutral-600` and disappear under 1100px to keep the workspace breathing.

The shape language is gentle and low-contrast. Radii step in five sizes — 3px / 6px / 8px / 12px / 16px / pill — with **6px (`--radius-md`) as the default** for buttons, inputs, nav items, and chips. Borders are 1px and prefer `--neutral-200` on light, `rgba(255,255,255,0.06–0.08)` on the dark sidebar. Shadows are restrained: `--shadow-xs` and `--shadow-sm` for resting cards, `--shadow-xl` only on modals and the notification panel. Status is communicated through a fixed five-color semantic palette (success green, warning amber, danger red, info blue, purple) rendered exclusively as light-tint pills with darker text, never as solid fills inside the content area.

**Key Characteristics:**
- Light workspace + dark sidebar split, joined by a single cobalt accent (`#336dfc`)
- Pretendard body / Outfit display / JetBrains Mono — Korean-first, bilingual
- Soft radial gradient backgrounds (top-left cobalt halo on the canvas, top-of-sidebar cobalt halo on the rail)
- 6px default radius, 12–16px on cards and modals, pill on chips and badges
- Five-color semantic system rendered as light-tint pills with `pill-dot` indicators
- Pinned sidebar (260px / 64px collapsed / hidden under 768px) with avatar gradient brand mark
- Top progress bar driven by `pendingRequests` for every in-flight fetch
- Dark theme inverts neutrals and softens accents to `#5996ff`/`#8ebbff`, never pure black
- Inline `LoadingInline` spinners per heavy section instead of a blocking overlay
- 1px white-translucent border on every avatar to separate it from any background

## 2. Color Palette & Roles

### Brand & Accent
- **Primary 500 — Cobalt** (`#336dfc`): The single brand color. Used for primary buttons, links, active states, focus rings, the top progress bar, and the `theme-color` meta. Appears in both themes.
- **Primary 600 — Deep Cobalt** (`#1b4af1`): Hover and pressed states for primary buttons. Also the secondary stop in the progress bar gradient.
- **Primary 400 — Sky Cobalt** (`#5996ff`): Brand mark gradient endpoint, hover for outlined buttons, dark-theme primary-600 alias.
- **Primary 300 — Mist Cobalt** (`#8ebbff`): Active sidebar item color on the dark rail.
- **Primary 50 — Cobalt Tint** (`#eef4ff`): Hover wash for ghost interactions, focus shadow base, primary pill background.
- **Primary 700–950**: Reserved for the brand-mark gradient (`linear-gradient(135deg, var(--primary-400), var(--primary-700))`) used on the brand icon and user avatars.

### Workspace Surfaces (Light)
- **Canvas Gradient** (`linear-gradient(180deg, #f8f9fb 0%, #eef2f8 100%)` + `radial-gradient(circle at top left, rgba(51,109,252,0.12), transparent 24%)`): The body background. Cool gray with a barely-perceptible cobalt halo bleeding from the top-left corner.
- **Surface 0 — Card** (`#ffffff`): Default card, modal, and input background.
- **Surface 25 — Subtle** (`#f8f9fb`): Page-level subtle wash, disabled background.
- **Surface 50 — Hover** (`#f1f3f7`): Hover state for ghost surfaces, secondary buttons.
- **Surface 100 — Chip** (`#e3e7ee`): Default pill/chip background.

### Sidebar Surfaces (Dark, persistent in both themes)
- **Sidebar Gradient** (`linear-gradient(180deg, #1a1d24 0%, #212735 100%)` + `radial-gradient(circle at top, rgba(51,109,252,0.24), transparent 30%)`): The persistent navigation rail — deep navy with a stronger cobalt halo at the top.
- **Sidebar Hover** (`rgba(255,255,255,0.08)`): Active and hover state for nav items inside the sidebar.
- **Sidebar Border** (`rgba(255,255,255,0.06)`): Right edge of the sidebar, divider above the user bar.
- **Sidebar Search** (`rgba(255,255,255,0.04)` resting / `rgba(255,255,255,0.08)` focused): Search input on the sidebar.

### Dark Theme Canvas
- **Dark Body** (`linear-gradient(180deg, #12151c 0%, #181c28 100%)`): The dark-theme workspace background — softer than pure black to reduce eye strain.
- **Dark Surface 0** (`#1a1d24`): Cards and modals in dark mode.
- **Dark Surface 50** (`#232836`): Hover and elevated surfaces in dark mode.

### Text & Content
- **Ink — Primary** (`--neutral-900` `#2a2e38`): Default body text.
- **Ink — Title** (`--neutral-950` `#1a1d24`): Page titles and headlines.
- **Ink — Body** (`--neutral-700` `#464c5b`): Body text on cards.
- **Ink — Secondary** (`--neutral-600` `#555d70`): Sub-titles, descriptions.
- **Ink — Muted** (`--neutral-500` `#6a748a`): Placeholders, metadata, sidebar labels.
- **Ink — Disabled** (`--neutral-400` `#8490a5`): Disabled text, avatar borders.
- **Sidebar Text — Primary** (`#ffffff`): Brand wordmark, user name on the dark rail.
- **Sidebar Text — Body** (`rgba(255,255,255,0.78)`): Sidebar default text.
- **Sidebar Text — Muted** (`var(--neutral-500)`): Sidebar section labels, metadata.

### Borders & Dividers
- **Border Default** (`--neutral-200` `#c8ceda`): Standard border for inputs, secondary buttons, refresh buttons, the team-select.
- **Border Subtle** (`--neutral-100` `#e3e7ee`): Card-internal dividers, attachment chips.
- **Border Strong** (`--neutral-300` `#a8b1c2`): Hover border on secondary buttons.
- **Sidebar Border** (`rgba(255,255,255,0.06–0.08)`): All borders inside the dark rail.

### Status — Semantic Pills
Each status color comes as a triple: `*-light` (background tint), `*-base` (dot/icon), `*-dark` (text). Always paired this way inside a pill.
- **Success** (`#e8f7ed` / `#22a352` / `#1a7d3f`): Completed, active, succeeded.
- **Warning** (`#fff5e0` / `#f5a623` / `#c47f0a`): In-progress, pending, attention.
- **Danger** (`#fde8e8` / `#e53535` / `#b42525`): Blocked, failed, deploy badge, destructive hover.
- **Info** (`#e5f2ff` / `#2d8cf0` / `#1a6cc4`): Informational, neutral state callouts.
- **Purple** (`#f0e8ff` / `#7c4dff` / `#5a35b8`): Special category — releases, custom tags, the global "purple tone" affordance shared across pills, dots, prio bars, legends, and status segments.

### Notification Type Tints
Used only on the notification panel icon backgrounds:
- **Assigned** (`rgba(51,109,252,0.12)` on `#5b8def`)
- **Commented** (`rgba(34,163,82,0.12)` on `#22a352`)
- **Mentioned** (`rgba(245,166,35,0.12)` on `#f5a623`)

### Overlays
- **Modal Backdrop** (`rgba(0,0,0,0.4)`): Standard modal and mobile-sidebar overlay.
- **Image Lightbox** / **Thumb Remove** (`rgba(0,0,0,0.55)`): Stronger overlay for media controls.

## 3. Typography Rules

### Font Family
- **Display**: `'Outfit', 'Pretendard', -apple-system, sans-serif` — geometric sans for headlines, brand mark, avatar initials, panel titles, and `header-title`.
- **Body**: `'Pretendard', -apple-system, BlinkMacSystemFont, sans-serif` — Korean-optimized sans for all UI body, navigation, buttons, inputs.
- **Mono**: `'JetBrains Mono', 'Menlo', monospace` — issue codes (`PROJ-123`), version strings, counts, sidebar version footer.
- **Loading strategy**: Pretendard self-hosted via jsDelivr (`@v1.3.9`); Outfit and JetBrains Mono via Google Fonts. CDN preconnect on `<head>`.

### Hierarchy

| Role | Font | Size | Weight | Line Height | Notes |
|------|------|------|--------|-------------|-------|
| Page Title | Outfit | 2rem (32px) | 400 | 1.5 | `header-title` on `--neutral-950`. Drops to 1.25rem under 768px. |
| Page Subtitle | Pretendard | 0.875rem (14px) | 400 | 1.5 | `header-subtitle` on `--neutral-600`. Hidden under 1100px. |
| Section Title | Outfit | 1.125rem (18px / `--text-lg`) | 700 | 1.5 | Modal/panel titles e.g. `noti-panel-title`. |
| Brand Wordmark | Outfit | 1.125rem (18px) | 400 (display weight) | 1 | Sidebar brand text on `#fff`. |
| Avatar Initial | Outfit | 16px (40×40) / 13px (32×32 collapsed) | 700 | 1 | White on cobalt gradient, `linear-gradient(135deg, primary-400, primary-700)`. |
| Body Default | Pretendard | 0.875rem (14px / `--text-base`) | 400 | 1.5 | Default body on `--neutral-900`. |
| Body Medium | Pretendard | 1rem (16px / `--text-md`) | 600 | 1.5 | User name, prominent labels. |
| Small | Pretendard | 0.8125rem (13px / `--text-sm`) | 400–500 | 1.45 | Notification body, form helpers, button labels. |
| Caption | Pretendard | 0.75rem (12px / `--text-xs`) | 400–500 | 1.5 | Sidebar labels, project counts, metadata. |
| Badge / Pill | Pretendard | 11px (`pill`) / 10px (`pill-sm`) | 500 | 1 | Pill chips, status pills. |
| Deploy Badge | Pretendard | 9px | 700 | 1 | Sidebar deploy badge with letter-spacing 0.03em. |
| Mono Code | JetBrains Mono | 12px | 600 | 1 | Issue codes inside notifications, sidebar `noti-code-link`. |
| Mono Version | JetBrains Mono | 10px | 400 | 1 | Sidebar version footer. |
| Eyebrow / Label | Pretendard | 10–12px (`--text-xxs`/`--text-xs`) | 600 | 1 | Small section labels, table column headers, weekday headers. May be uppercase with ≤0.04em tracking. Color must meet 4.5:1 (use `--neutral-500`+, not `--neutral-400`). |

### Principles
- **Three families, three roles**: Outfit for moments of identity (titles, brand, avatars), Pretendard for everything readable, JetBrains Mono only for fixed-width semantic content (codes, counts, versions). Don't cross roles.
- **Korean-first sizing**: Body text stays at 14px because Pretendard's Hangul reads better at slightly larger sizes than typical Latin UI. Don't drop body below 13px.
- **Headline weight stays light**: `header-title` runs at the default Outfit weight (400), not bold. The size carries the hierarchy, not the weight. Boldness (600–700) is reserved for emphasis inside small text and for avatar initials.
- **No tracking modifications**: The system does not adjust letter-spacing on body or display sizes (the only exception is the 9px deploy badge at 0.03em). Pretendard and Outfit are designed to ship at default tracking.
- **Mono for identity, not paragraph**: JetBrains Mono never carries body text; it only ever marks something machine-emitted (an issue code, a version, a count).

## 4. Component Stylings

### Buttons

**Primary Button (`btn btn-primary`)**
- Background: `var(--primary-500)` (`#336dfc`)
- Text: `#fff`
- Padding: 6–10px × 14–16px (varies by context)
- Radius: `var(--radius-md)` (6px)
- Border: none
- Font: 13px (`--text-sm`) weight 600
- Hover: `background: var(--primary-600)` (`#1b4af1`)
- Disabled: `opacity: 0.6; cursor: default`
- Loading: Pre-pend `.btn-spin` (12px circle, 0.7s linear spin)
- Use: Form submission, primary CTAs, "이슈 등록", "저장", login/signup.

**Ghost Button (`btn btn-ghost`)**
- Background: transparent
- Text: `var(--neutral-700)` (`#464c5b`)
- Padding: matches primary
- Radius: `var(--radius-md)`
- Border: `1px solid var(--neutral-200)`
- Hover: `background: var(--neutral-50)`
- Use: Cancel actions paired with a primary submit, secondary actions.

**Sidebar Icon Button (`sidebar-noti-btn`, `sidebar-logout`, `sidebar-new-issue-btn`)**
- Size: 28×28
- Background: transparent (or `rgba(255,255,255,0.08)` for new-issue)
- Color: `var(--neutral-500)` resting → `var(--neutral-200)` on hover
- Hover background: `rgba(255,255,255,0.08)` (or `var(--primary-600)` for new-issue)
- Radius: `var(--radius-md)`
- Use: Top-of-sidebar utilities, notification toggle, logout, quick create.

**Refresh Button (`refresh-btn`)**
- Size: 28×28
- Background: `var(--neutral-0)`
- Border: `1px solid var(--neutral-200)`
- Color: `var(--neutral-500)` → `var(--primary-500)` on hover, with `border-color: var(--primary-300)` and `background: var(--primary-50)`
- Spin animation: 0.6s linear single-shot when `.spinning`
- Use: Manual refresh of any list section.

**Today / Toolbar Button (`btn-today`, `btn-action`)**
- Background: transparent
- Border: `1px solid var(--neutral-200)`
- Text: 12px weight 500 in `var(--neutral-600)`
- Padding: 4px 10–12px
- Radius: `var(--radius-md)`
- Hover: `background: var(--neutral-50)`
- Use: Calendar/Gantt header utilities, settings row actions.

**Google OAuth Button (`btn-google`)**
- Background: `var(--neutral-0)`
- Border: `1px solid var(--neutral-200)`
- Padding: 10px full-width
- Radius: `var(--radius-md)`
- Hover: `border-color: var(--neutral-300); background: var(--neutral-25); box-shadow: var(--shadow-xs)`
- Use: Login screen only.

### Cards & Containers
- Background: `var(--neutral-0)` (white) on canvas, `#1a1d24` in dark mode
- Border: `1px solid var(--neutral-100)` (subtle) or `1px solid var(--neutral-200)` (standard)
- Radius: `var(--radius-lg)` (8px) for content cards, `var(--radius-xl)` (12px) for the notification panel and modal shells, `var(--radius-2xl)` (16px) for hero/feature cards
- Shadow: `var(--shadow-sm)` resting, `var(--shadow-xl)` for elevated overlays (notification panel: `0 16px 48px rgba(0,0,0,0.4)`)

### Header Chips & Selects
- **Header Chip** (`header-chip`): `padding: 10px 14px; border-radius: var(--radius-full); background: rgba(255,255,255,0.72); border: 1px solid rgba(255,255,255,0.8); box-shadow: var(--shadow-xs)` — frosted pill floating over the canvas.
- **Header Select** (`header-team-select`): `height: 34px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0)` with focus ring `border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50)`.

### Inputs & Forms
- **Text Input**: `padding: 6–10px × 10–14px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); font: inherit; outline: none.` Focus: `border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50)`.
- **Sidebar Search Input**: 30px tall, transparent-on-dark with `rgba(255,255,255,0.04)` background, 1px translucent white border. Focus brightens to `var(--primary-400)` border with `rgba(255,255,255,0.08)` background.
- **Date Input**: Native `input[type="date"]` with a custom calendar SVG icon overlaid at the right (stroked in `--neutral-400`).
- **Dark-mode override**: All inputs flip to `background: var(--neutral-100); color: var(--neutral-800)` to avoid blinding white fields.

### Pills & Badges (`pill`, `pill-sm`)
- Default: 11px weight 500, padding `3px 8px`, `border-radius: var(--radius-full)`, `background: var(--neutral-100)`, `color: var(--neutral-600)`
- Color variants: `.purple`, `.neutral`, `.info`, `.primary`, `.warning`, `.success`, `.danger` — each uses its `*-light` background and `*-dark` text
- `.pill-sm`: 10px font, padding `2px 7px`
- Optional `.pill-dot` (6×6 circle) or `.pill-cat-icon` (11×11 SVG) on the leading edge, colored to match the `*-base` token
- Hover: `transition: filter .1s, box-shadow .1s` — designers may pair with `filter: brightness(0.95)` for affordance

### Notification Panel (`noti-panel`)
- Position: `fixed; top: 8px; left: var(--sidebar-w)` — anchored to the sidebar's right edge
- Width: 380px, max-height 520px (mobile: full-width minus 8px margin, max-height 70vh)
- Background: `var(--neutral-800)` (`#1e2230` light fallback) with `1px solid rgba(255,255,255,0.08)` border
- Radius: `var(--radius-xl)` (12px), shadow `0 16px 48px rgba(0,0,0,0.4)`
- Item: `padding: 12px 20px; gap: 12px` with a 32×32 type-tinted icon, message in `--neutral-200`, time in `--neutral-500`
- Unread state: faint cobalt wash `background: rgba(51,109,252,0.06)` on the row
- Inline links: cobalt `var(--primary-400)` for both user mentions and code refs; code refs use mono 12px weight 600

### Modals
- Backdrop: `rgba(0,0,0,0.4)` covering the viewport, `z-index: 800–900`
- Container: White card on light, `#1a1d24` on dark, with `var(--radius-xl)` and `var(--shadow-xl)`
- Footer pattern: cancel-on-left (`btn-ghost`) + primary-on-right (`btn-primary`) with `margin-left: auto` on the primary
- IssueDetailModal and IssueRegisterModal share the same shell; the register modal is reused via Vue Teleport between the side-panel inline edit and the modal slot

### Sidebar (`sidebar`)
- Width: `var(--sidebar-w)` 260px, collapsible to 64px, hideable below 768px
- Three modes: `open`, `collapsed`, `hidden` (persisted to `localStorage['sidebarMode']`)
- Brand mark: 40×40 rounded-square (`var(--radius-xl)` 12px) with the cobalt brand gradient and a white Outfit initial
- Nav item: `padding: 8px 12px; gap: var(--space-3); border-radius: var(--radius-md)`. Hover/active = `rgba(255,255,255,0.08)`. Active text shifts to `var(--primary-300)`.
- Project dot: 10×10 with a `linear-gradient(135deg, primary-400, warning-base)` accent (collapsed: 10×10 stays the same)
- Mobile transition: `transform: translateX(-100%)` ↔ `translateX(0)` over 250ms with `var(--ease-default)`
- Bottom user bar: avatar (40×40 brand gradient with 1px white border), name (Outfit 16px 600 white), role (12px `--neutral-500`), then 28×28 notification + logout buttons
- Version footer: mono 10px in `--neutral-500` with optional pulsing red `sidebar-deploy-badge` (1.6s ease-in-out infinite pulse with red shadow expansion)

### Top Progress Bar (`top-progress`)
- Position: `fixed; top: 0; left: 0; right: 0; height: 3px; z-index: 10000`
- Background: `rgba(51,109,252,0.12)` track with `0 1px 4px rgba(51,109,252,0.25)` glow
- Bar: 35% wide gradient `transparent → primary-500 → primary-600 → transparent` sliding `-35% → 100%` over 1.1s ease-in-out infinite
- Visibility driven by `pendingRequests` ref in `api/client.ts`

### Avatars
- Default circle, `border-radius: var(--radius-xl)` (12px square-ish corners on the brand mark; circle on user avatars via `.avatar*` classes)
- Sizes: 40×40 (sidebar/user-bar), 32×32 (collapsed sidebar, notification icons), with `as-avatar-sm` for inline lists
- Universal rule: every `.avatar*` class wears `border: 1px solid var(--neutral-500); box-sizing: border-box` — a thin cool-gray ring that separates avatars from any background, including the dark sidebar
- Theme color may be applied as inline `background`; team color is layered as inline `box-shadow: 0 0 0 2px <color>`

### Loading Indicators
- **LoadingInline** (`<LoadingInline block label="..." />`): per-section spinner + label, used on every heavy fetch
- **btn-spin**: 12×12 circular border with transparent top, 0.7s infinite spin — drops in as a button's first child while submitting
- **Spinner**: `border: 2px solid currentColor; border-top-color: transparent` — inherits the button text color so it works on every background
- **Skeleton** (`Skeleton.vue`): used sparingly for first-paint placeholders; the standard pattern is the top progress bar plus inline spinners

## 5. Spacing & Layout

### Spacing Scale (`--space-*`)
Multiples of 4 with a deliberate gap at 7 (28px is rare):
- `--space-1` 4px · `--space-2` 8px · `--space-3` 12px · `--space-4` 16px · `--space-5` 20px · `--space-6` 24px · `--space-8` 32px · `--space-10` 40px · `--space-12` 48px · `--space-16` 64px

### Radius Scale (`--radius-*`)
- `sm` 3px (table cells, tiny chips) · `md` **6px (default)** · `lg` 8px (cards) · `xl` 12px (modals, brand mark, panel) · `2xl` 16px (hero callouts) · `full` 9999px (pills, scope toggle, deploy badge)

### Shadow Scale
- `--shadow-xs` `0 1px 2px rgba(26,29,36,0.05)` — header chips, hover lift on subtle buttons
- `--shadow-sm` `0 1px 3px rgba(26,29,36,0.08), 0 1px 2px rgba(26,29,36,0.04)` — resting cards
- `--shadow-md` `0 4px 6px -1px / 0 2px 4px -2px` — popovers, dropdowns
- `--shadow-xl` `0 20px 25px -5px / 0 8px 10px -6px` — modals, notification panel (with extra `0 16px 48px rgba(0,0,0,0.4)` for the panel)

### Layout Skeleton
- **Shell**: `display: flex; height: 100vh; overflow: hidden` — sidebar + main, no body scroll
- **Sidebar**: `width: var(--sidebar-w) (260px)`, internally `padding: var(--space-5); gap: var(--space-5)` flex column
- **Main**: `flex: 1; display: flex; flex-direction: column; min-width: 0`
- **Header**: `min-height: var(--header-h) (88px); padding: var(--space-5) var(--space-8)` with `gap: var(--space-4)`
- **Content**: `flex: 1; min-height: 0; padding: 0 var(--space-5) var(--space-5); overflow: hidden` — each view manages its own internal scroll
- **Modal layer**: `position: fixed; inset: 0; z-index: 800–900` for backdrop, `z-index: 901` for the panel itself, `z-index: 10000` for the top progress bar (always above everything)

### Breakpoints
- **≤ 1100px**: header subtitle hides
- **≤ 1000px (and > 768)**: sidebar auto-collapses to 64px when it was open
- **≤ 768px (mobile)**: sidebar becomes a 280px overlay with backdrop, header drops to 1.25rem title and tighter padding (`var(--space-3) var(--space-4)`), notification panel goes full-width with 8px side margin and 70vh max-height

### Z-Index Reservations
- 800 — sidebar overlay (mobile)
- 801 — sidebar overlay container
- 900 — notification overlay (closes panel on outside click)
- 901 — notification panel itself
- 10000 — top progress bar (always-on-top)

## 6. Motion & Interaction

### Easing & Duration
- **Default ease**: `--ease-default` `cubic-bezier(0.2, 0, 0, 1)` — Linear-style snap-out used for sidebar slide and most transitions
- **Fast**: `--duration-fast` 120ms — pill hover, color shifts
- **Normal**: `--duration-normal` 200ms — most state transitions
- **Common explicit values**: 100ms (`.1s`) for color/background hovers, 150ms (`.15s`) for button shifts, 250ms for the sidebar slide

### Recurring Animations
- **`refreshSpin`** — 0.6s linear single rotation (`from { 0deg } to { -360deg }`) on `.refresh-btn.spinning svg`. Counter-clockwise to read as "rewind / refetch."
- **`btnSpin`** — 0.7s linear infinite rotation on `.btn-spin` while a submit is pending. Inherits `currentColor`.
- **`notiSpin`** — 0.7s linear infinite on `.noti-refresh.spinning svg`. Same speed as `btnSpin` for consistency.
- **`top-progress-slide`** — 1.1s ease-in-out infinite on the global progress bar, sweeping a 35% gradient from `-35% → 100%`.
- **`deployPulse`** — 1.6s ease-in-out infinite on the sidebar deploy badge: scale 1 → 1.08 with an expanding 0→4px red glow, signaling a live deploy.
- **Sidebar transition** — `transform 250ms var(--ease-default)` on mobile slide.
- **No spring physics, no parallax, no entrance animations on content.** The system relies on instant state changes plus these few targeted loops.

### Interaction Patterns
- **Hover affordance** is almost always background-only (e.g. `var(--neutral-50)`, `rgba(255,255,255,0.08)` on dark) — no scale, no shadow lift outside of the dedicated hover-lift on `cmt-att-thumb` (subtle border + 8px cobalt drop).
- **Focus rings** are 3px cobalt-tinted shadows (`box-shadow: 0 0 0 3px var(--primary-50)`) paired with a `--primary-400` border. Don't use the browser default outline.
- **Active states** use color, not weight. Active sidebar items shift text to `--primary-300` and gain the `rgba(255,255,255,0.08)` background; active scope-toggle pills go solid cobalt.
- **Loading is layered**: top progress bar always animates while any fetch is pending; section-level `LoadingInline` shows for slow fetches; a button's own `btn-spin` indicates per-action latency. Avoid full-screen spinners; the `LoadingOverlay` exists but is reserved for blocking transitions like login.
- **Toggle persistence**: sidebar mode and theme preference both persist to `localStorage`. State changes apply immediately, no transition delay on layout-affecting toggles.

## 7. Voice & Tone

### Language
- **Korean-first, bilingual**. The product runs through `vue-i18n` with Korean as the primary locale; English strings exist for international users. UI labels in Korean stay informal-polite (해요체) — "이슈 등록", "저장", "취소", "할당된 전체 이슈". Error and confirmation copy uses neutral, action-oriented phrasing without exclamation marks.
- **No marketing flourish** inside the product. Buttons say what they do ("저장", "이슈 등록"), not what the user will feel ("Let's go!").
- **Mono for machine-emitted strings**. Issue codes (`PROJ-123`), version strings (`v0.11.1`), and counts always render in JetBrains Mono so they read as identifiers, not prose.

### Microcopy Patterns
- **Section labels** are short, often single-word, in `--neutral-500` 12px (e.g. "프로젝트", "내 이슈", "팀").
- **Counts** appear inline as mono captions next to the label they qualify, never in parentheses.
- **Empty states** use centered 14px `--neutral-500` copy with comfortable padding (40px 20px on the notification panel) — no illustrations, no CTAs unless the user is expected to act.
- **Time** is rendered relatively in caption size (12px `--neutral-500`) using locale-aware formatting.
- **Inline mentions** of users render as cobalt-bold text (`color: var(--primary-400); font-weight: 600`) — clickable, with a `--primary-300` hover and underline.

### Notification Voice
- Subject-verb-object Korean: "{user}님이 이슈 {code}에 코멘트를 남겼습니다."
- The actor and the issue code carry the cobalt link styling; the verb stays in body color. The reader's eye lands on **who did what to which issue**.

## 8. Brand Essence

The Issue Tracker is the **internal cockpit for an engineering team that prefers calm to flash**. It is meant to feel like a well-tuned tool: light, fast, opinionated about defaults but generous about modes. The design vocabulary is intentionally narrow — one accent color, three type families, six radii, five status colors — so that the content (issues, projects, releases, mentions) carries the visual weight, not the chrome.

The split between the dark navigation rail and the light workspace is the system's signature. The sidebar is identity, persistence, and orientation — it never goes away, it always carries the brand mark and the user. The workspace is volatile — it changes per route, scrolls independently, fills with whatever content the user is operating on. The cobalt accent is the bridge: the same `#336dfc` lights the sidebar's halo, paints the primary buttons inside the workspace, and threads the top progress bar that connects every fetch to the user's awareness.

The Korean-first typography choice is not decorative — it's a statement that the team this product serves reads Korean primarily, and the UI is sized and weighted for Hangul legibility before Latin. The Outfit/Pretendard pairing keeps Latin headlines geometric and confident while letting Korean body run on Pretendard's superior Hangul rendering.

## 9. Anti-Patterns — What Not to Do

- **Don't introduce a second accent color.** Cobalt (`#336dfc`) is the only chromatic brand color. Status colors (success/warning/danger/info/purple) are semantic — they only appear inside pills, dots, and status indicators, never as button fills or link colors.
- **Don't use solid status fills on buttons or large surfaces.** Status is communicated as a light-tint pill (`*-light` background + `*-dark` text + `*-base` dot). A solid green button reads as a primary CTA in this system, which is wrong.
- **Don't darken the canvas to pure black in dark mode.** The dark theme uses `#12151c → #181c28`, not `#000`. Pure black breaks the soft-cobalt halo and clashes with the neutral inversion.
- **Don't bold headlines.** `header-title` is Outfit 2rem at the default weight (400). Size carries hierarchy. Bolding (600–700) is reserved for small text emphasis and avatar initials.
- **Don't use ALL CAPS for body text, sentences, titles, or button labels.** Pretendard and Outfit ship at default tracking. Uppercase is allowed *only* for small eyebrow/label text — table column headers, weekday headers, section eyebrows — at `--text-xxs`/`--text-xs`, weight 600, tracking ≤0.04em, and a color that meets 4.5:1 contrast (`--neutral-500` or darker, never `--neutral-400`). The 9px deploy badge (0.03em) also stays. Never widen tracking on body or display sizes.
- **Don't add entrance animations or scale-up hovers.** Hover affordance is background-color only. Movement is reserved for loading states (`btnSpin`, `top-progress-slide`, `deployPulse`) and the sidebar slide on mobile.
- **Don't add radii outside the scale.** 3 / 6 / 8 / 12 / 16 / pill. Default is 6px. Never `4px`, never `10px`, never `20px`.
- **Don't use a full-screen blocking spinner for routine fetches.** The pattern is: top progress bar (always-on for pending requests) + section-level `LoadingInline` + per-button `btn-spin`. `LoadingOverlay` is for blocking transitions like login only.
- **Don't render issue codes, versions, or counts in the body font.** They must stay in JetBrains Mono so users parse them as identifiers, not prose.
- **Don't forget the 1px avatar border.** Every `.avatar*` element wears `border: 1px solid var(--neutral-500)` so it separates from any background — especially the dark sidebar and team-color shadows.
- **Don't put marketing language in product UI.** Buttons say what they do. Empty states describe the absence, not how to feel about it.
- **Don't bypass `--space-*` and inline px gaps.** Spacing tokens exist so collapsed/mobile modes can rebalance the rhythm without hunting through every component.
- **Don't make the sidebar scroll independently of its sections.** The sidebar uses `overflow-y: auto` on the rail itself, but content groups stay together — don't nest scrollable lists inside it.
- **Don't rebuild forms inline.** Every issue create/edit goes through `IssueRegisterModal` reused via Vue Teleport between side-panel and modal contexts. A second instance breaks form state.
