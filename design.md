# Design — Issue Tracker CRM workspace

This file locks the visual system for the CRM ticket and customer-management
surfaces. It records the existing application system; it does not replace the
runtime theme catalog in `web/public/themes/`.

## Genre

Modern-minimal with a utilitarian, high-density application voice.

## Macrostructure family

- App pages: Workbench — a narrow context rail beside a primary working canvas.
- Record detail: Workbench summary — compact grouped facts with no nested cards.
- Forms: Workbench editor — inquiry content is primary; intake metadata is secondary.

## Theme

The active application theme is authoritative. CRM surfaces consume the existing
`--primary-*`, `--neutral-*`, semantic, spacing, radius, shadow, and typography
tokens. They must remain compatible with every file in `web/public/themes/` and
with both light and dark modes.

## Typography

- Display: `var(--font-display)` (Outfit in the default theme), weight 600–700.
- Body: `var(--font-body)` (Pretendard in the default theme), weight 400–600.
- Mono: `var(--font-mono)` (JetBrains Mono), ticket codes and tabular values only.
- Headings are roman and left aligned.

## Spacing

Use the existing 4-point `--space-1` through `--space-16` scale. Prefer UnoCSS
spacing utilities backed by those variables. Raw spacing values are reserved for
small optical corrections only.

## Motion

- Motion-cut by default; CRM work is read-and-edit, not presentation.
- Existing control colour transitions may remain.
- Focus indication is immediate and uses the existing theme focus treatment.
- Reduced-motion behaviour follows the application-wide rules.

## Shared component policy

- Reuse `.panel`, `.card`, `.card-title`, `.card-head`, `.card-count`, `.field`,
  `.btn`, `.btn-primary`, `.btn-outline`, `.btn-text`, and `.btn-action`.
- Reuse `ComboSelect`, `SegmentSelect`, and `AssigneeSelect` for their existing
  interaction and accessibility contracts.
- New scoped CSS may define page composition, responsive collapse, and CRM-only
  information rhythm. It must not recreate shared control chrome.

## CRM information hierarchy

1. Customer context — customer, contact, phone.
2. Inquiry — subject and content.
3. Intake metadata — received time, channel, type, category, and cause.
4. Ownership — assignee and status.
5. Resolution — resolved time, method, note, and fault classification.

Create and edit surfaces use the same hierarchy. Read-only summaries use the
same group order so users do not have to relearn the record between modes.

## Responsive behaviour

- Below 60rem, the form workbench becomes one column.
- Below 48rem, customer management becomes list-first; the selected customer
  detail follows below it.
- Fixed multi-column field rows collapse before labels or actions wrap.
- No CRM screen may introduce horizontal scrolling at 320, 375, 414, or 768px.

## What CRM pages must share

- The same panel border, radius, title weight, label treatment, and action voice.
- Primary colour only for selected state, focus, and the main save/create action.
- Neutral surfaces for information grouping; no decorative gradients or new hues.
- One containment layer per section; no card inside another bordered card.

## Per-page allowances

- Ticket forms may use a sticky action footer.
- Customer management may keep a persistent customer rail on desktop.
- Ticket detail may compress empty fields, but it must preserve group order.

## Hallmark record

- Genre: modern-minimal
- Macrostructure: Workbench
- Theme: existing application theme catalog
- Enrichment: none — function carries the page
- Motion: state feedback only

