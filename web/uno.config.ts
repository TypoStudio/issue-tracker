import { defineConfig, presetWind3 } from 'unocss'

// Bridges the existing theme system (the CSS variables in public/themes/*.css) into UnoCSS utilities.
// text-primary, bg-neutral-0, p-4, rounded-md, shadow-sm and the rest all reference var(--…), so theme
// switching and dark mode carry through to the utilities too — keeping the rule of using tokens rather than hardcoded colors.
//
// The app toggles dark mode with <html data-theme="dark">, so the dark: variant maps to that selector.
export default defineConfig({
  presets: [
    presetWind3({
      dark: { dark: '[data-theme="dark"]', light: '[data-theme="light"]' },
    }),
  ],
  // The global border reset (Tailwind's preflight approach) is deliberately omitted — `*{border-width:0}`
  // would reach the whole app, including everything not being migrated, and strip the borders from existing
  // elements that rely on the browser default — a violation of the incremental-migration principle.
  // Instead, every use of the `border`/`border-2` utilities also spells out `border-solid` (or
  // `border-dashed`), because presetWind3's border utilities set only the width and never the style.
  // theme deep-merges with the preset defaults — only the keys below are overridden with tokens; the rest of the default scales stand.
  theme: {
    colors: {
      primary: {
        DEFAULT: 'var(--primary-500)',
        50: 'var(--primary-50)', 100: 'var(--primary-100)', 200: 'var(--primary-200)',
        300: 'var(--primary-300)', 400: 'var(--primary-400)', 500: 'var(--primary-500)',
        600: 'var(--primary-600)', 700: 'var(--primary-700)', 800: 'var(--primary-800)',
        900: 'var(--primary-900)', 950: 'var(--primary-950)',
      },
      neutral: {
        0: 'var(--neutral-0)', 25: 'var(--neutral-25)', 50: 'var(--neutral-50)',
        100: 'var(--neutral-100)', 200: 'var(--neutral-200)', 300: 'var(--neutral-300)',
        400: 'var(--neutral-400)', 500: 'var(--neutral-500)', 600: 'var(--neutral-600)',
        700: 'var(--neutral-700)', 800: 'var(--neutral-800)', 900: 'var(--neutral-900)',
        950: 'var(--neutral-950)',
      },
      danger: { DEFAULT: 'var(--danger-base)', light: 'var(--danger-light)', dark: 'var(--danger-dark)' },
      success: { DEFAULT: 'var(--success-base)', light: 'var(--success-light)', dark: 'var(--success-dark)' },
      warning: { DEFAULT: 'var(--warning-base)', light: 'var(--warning-light)', dark: 'var(--warning-dark)' },
      info: { DEFAULT: 'var(--info-base)', light: 'var(--info-light)', dark: 'var(--info-dark)' },
      purple: { DEFAULT: 'var(--purple-base)', light: 'var(--purple-light)', dark: 'var(--purple-dark)' },
    },
    spacing: {
      1: 'var(--space-1)', 2: 'var(--space-2)', 3: 'var(--space-3)', 4: 'var(--space-4)',
      5: 'var(--space-5)', 6: 'var(--space-6)', 8: 'var(--space-8)', 10: 'var(--space-10)',
      12: 'var(--space-12)', 16: 'var(--space-16)',
    },
    borderRadius: {
      sm: 'var(--radius-sm)', md: 'var(--radius-md)', lg: 'var(--radius-lg)',
      xl: 'var(--radius-xl)', '2xl': 'var(--radius-2xl)', full: 'var(--radius-full)',
    },
    boxShadow: {
      xs: 'var(--shadow-xs)', sm: 'var(--shadow-sm)', md: 'var(--shadow-md)', xl: 'var(--shadow-xl)',
    },
    // A [size, lineHeight] tuple — leaving lineHeight as inherit means the text-* utilities change only the
    // font size and let line spacing be inherited. Passing a bare string makes UnoCSS force line-height:1 and the layout collapses.
    fontSize: {
      xxxs: ['var(--text-xxxs)', 'inherit'], xxs: ['var(--text-xxs)', 'inherit'],
      xs: ['var(--text-xs)', 'inherit'], sm: ['var(--text-sm)', 'inherit'],
      md: ['var(--text-md)', 'inherit'], base: ['var(--text-base)', 'inherit'],
      lg: ['var(--text-lg)', 'inherit'], xl: ['var(--text-xl)', 'inherit'],
      '2xl': ['var(--text-2xl)', 'inherit'], '3xl': ['var(--text-3xl)', 'inherit'],
      '4xl': ['var(--text-4xl)', 'inherit'], '5xl': ['var(--text-5xl)', 'inherit'],
    },
    fontFamily: {
      body: 'var(--font-body)', display: 'var(--font-display)', mono: 'var(--font-mono)',
    },
  },
  // Only the "base box" structure of shared components is defined as shortcuts, gathering the utility
  // combinations in one place (uno.config.ts) so they inherit dark mode and theme variants automatically.
  // Tones and states (primary/danger/selected/disabled, …) are still handled by main.scss's compound-selector
  // rules plus :class bindings in templates, since a shortcut is a static list of utilities and can't express
  // conditional state. The class names below are unchanged, so main.scss's delta-only overrides and every template call site stay as they are.
  shortcuts: {
    card: 'bg-neutral-0 border border-solid border-neutral-100 rounded-xl shadow-xs p-5',
    // mt-0: it's often rendered as h2/h3/p, so the UA's default margin-block-start has to be suppressed (base.css has no heading reset).
    'card-title': 'inline-flex items-center gap-[6px] font-display text-md font-semibold text-neutral-900 mt-0 mb-4',
    'card-title-row': 'flex items-center gap-2 mb-4',
    'card-title-spacer': 'flex-1',
    'card-head': 'flex items-center justify-between gap-2',
    'card-desc': 'text-sm text-neutral-500 mb-4',
    // The child-count badge beside a section card title. Shared across the settings screens — don't redefine it per view.
    'card-count': 'font-mono text-xs font-medium text-neutral-500 bg-neutral-100 py-px px-[7px] rounded-full',
    'card-title-icon':'w-4 h-4 text-neutral-500 shrink-0',
    'ui-empty': 'text-center text-neutral-400 text-sm py-5',
    'modal-overlay': 'fixed inset-0 flex items-center justify-center p-4 bg-[var(--overlay-strong,rgba(0,0,0,0.45))] z-[1000]',
    'modal-close': 'inline-flex bg-transparent border-none cursor-pointer text-neutral-500 p-1 rounded-md shrink-0 hover:enabled:bg-neutral-100 disabled:opacity-40 disabled:cursor-default',
    'dropdown-item': 'flex items-center gap-2 w-full py-[7px] px-[10px] text-sm text-neutral-700 border-none bg-transparent rounded-md text-left cursor-pointer whitespace-nowrap transition-colors duration-100 hover:bg-neutral-50',
    pill: 'inline-flex items-center gap-[5px] text-xs font-medium py-[2px] px-[7px] rounded-full border border-solid border-transparent bg-neutral-100 text-neutral-600 whitespace-nowrap cursor-pointer',
    'pill-sm': 'text-xxs py-[2px] px-[7px]',
    'pill-lg': 'py-1 px-[10px]',
    'pill-chev': 'opacity-40 ml-[1px] align-middle',
    'pill-dot': 'w-[6px] h-[6px] rounded-full inline-block shrink-0 bg-neutral-400',
    'pill-cat-icon': 'w-[11px] h-[11px] shrink-0',
    btn: 'inline-flex items-center justify-center gap-[5px] text-sm font-medium h-8 box-border py-0 px-[14px] rounded-md border-none whitespace-nowrap no-underline cursor-pointer transition-colors duration-150 disabled:opacity-60 disabled:cursor-default',
    'btn-primary': 'bg-primary-600 text-white hover:enabled:bg-primary-700 dark:bg-primary-600 dark:hover:enabled:brightness-90',
    'btn-ghost': 'bg-transparent text-neutral-700 border border-solid border-neutral-200 hover:enabled:bg-neutral-50 hover:enabled:border-neutral-300',
    'btn-outline': 'bg-transparent text-neutral-700 border border-solid border-neutral-200 hover:enabled:bg-neutral-50 hover:enabled:border-neutral-300',
    'btn-danger': 'bg-danger text-white hover:enabled:brightness-[.92]',
    // The tiny action and pager buttons inside list rows. Unlike btn they have no fixed height and do have a border.
    // Tone variants (.danger and friends) can't be expressed as a shortcut, so they live as deltas in each call site's scoped SCSS.
    'btn-mini': 'inline-flex items-center gap-1 font-[inherit] text-xxs font-semibold py-[3px] px-2 rounded-md border border-solid border-neutral-200 bg-neutral-0 text-neutral-600 whitespace-nowrap cursor-pointer transition-all duration-100 hover:enabled:border-neutral-300 hover:enabled:bg-neutral-50 disabled:opacity-50 disabled:cursor-default',
    'btn-sm': 'h-[28px] py-0 px-[10px] text-xs',
    'btn-xs': 'h-[24px] py-0 px-2 text-xs',
    'btn-lg': 'h-[44px] py-0 px-5 font-semibold',
    'sub-btn': 'inline-flex items-center gap-[3px] text-xs font-medium text-neutral-500 whitespace-nowrap cursor-pointer py-[2px] px-2 rounded-md border border-solid border-neutral-200 bg-neutral-0 transition-all duration-100 hover:enabled:text-primary-600 hover:enabled:border-primary-300 hover:enabled:bg-primary-50 disabled:text-neutral-300 disabled:border-neutral-100 disabled:bg-transparent disabled:cursor-not-allowed',
    panel: 'flex flex-col min-h-0 overflow-hidden bg-neutral-0 border border-solid border-neutral-100 rounded-xl shadow-xs',
    'btn-text': 'bg-transparent text-neutral-600 border-none hover:enabled:bg-neutral-100 hover:enabled:text-neutral-800',
    'btn-action': 'inline-flex items-center gap-1 border-none bg-transparent text-xs text-neutral-500 py-1 px-2 rounded-sm whitespace-nowrap cursor-pointer transition-colors duration-100 hover:enabled:bg-neutral-100 hover:enabled:text-neutral-800',
    field: 'h-8 box-border py-0 px-3 border border-solid border-neutral-200 rounded-md text-sm text-neutral-900 bg-neutral-0 outline-none transition-[border-color,box-shadow] duration-150 focus:border-primary-400 focus:shadow-[0_0_0_3px_var(--primary-50)] placeholder:text-neutral-400',
    'field-sm': 'h-[28px] py-0 px-2 text-sm',
    'field-color': 'w-8 h-8 box-border p-[2px] bg-neutral-0 border border-solid border-neutral-200 rounded-md cursor-pointer shrink-0',
    avatar: 'flex items-center justify-center rounded-full text-white shrink-0',
    'nav-btn': 'w-8 h-8 flex items-center justify-center bg-neutral-0 border border-solid border-neutral-200 rounded-md text-neutral-600 cursor-pointer hover:bg-neutral-50',
    'search-btn': 'absolute right-1 top-1/2 -translate-y-1/2 w-[22px] h-[22px] flex items-center justify-center border-none bg-transparent text-neutral-500 rounded-sm cursor-pointer p-0 hover:bg-neutral-100 hover:text-primary-500',
    // border-b-solid rather than border-solid (which styles all four sides) — since preflight doesn't zero out
    // border-width, styling all four sides would draw the unspecified top, left and right at the browser default (medium = 3px).
    // The pager at the bottom of a list — shared by the org list, member list and user management.
    pager: 'flex items-center justify-center gap-3 mt-3',
    'pager-info': 'text-sm text-neutral-500 tabular-nums',
    'list-head':'bg-neutral-25 text-xxs text-neutral-500 uppercase tracking-[0.04em] border-b border-b-solid border-neutral-100',
    'section-title': 'text-xs font-semibold text-neutral-500 uppercase tracking-[0.04em]',
  },
})
