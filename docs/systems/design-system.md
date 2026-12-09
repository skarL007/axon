# Design System — Axon "Sessão de cinema"

Axon is a fork of Axon. Its identity, "Sessão de cinema", replaces
upstream's "Aether Drift" palette and type; the material tiers, input tiers
and layout rules below are inherited unchanged and still bind every surface.

Styles: `packages/web/src/styles/globals.css`
Theme: `packages/web/tailwind.config.js`
Fonts: Figtree for running text; Fraunces (variable, `SOFT` 50, `WONK` 0) for titles only; Inter for the Russian UI; the platform CJK stack for Chinese; DM Sans and system faces as fallbacks (see `docs/systems/localization.md`, "The landing page"). Fraunces has no Cyrillic or Han, so Russian and Chinese titles stay in the body face.

---

## Principles

- A cinema club for a group of friends: warm, intimate, crafted, calm. The lights dim, the screen glows.
- Calm over flashy. Warm over cool.
- Light is the accent. Gradients appear only as light (the projector beam on the auth stage, the marquee wash on a lit row, the glow around the stage), always built from tokens, never as decoration for its own sake.
- Quiet glass (felt, not seen). Minimal shadows.
- Two-material system: solid matte panels for content (75%), frosted glass bubbles for persistent controls (25%)
- `prefers-reduced-transparency` → fall back to solid surfaces; `prefers-reduced-motion` → no flicker, breathing, rising or sliding
- NOT a Discord clone — Axon has its own visual identity

## Settings organization

Settings tabs split on ownership. **Appearance** holds preferences that belong
to this browser or app: language, interface scale and dark room (the cinema
viewing mode, see "Cinema stage") and the colour theme (see "Themes") today, display density later. They are stored locally and they work on the login screen, before
there is an account. **Account** holds what lives on the server and follows the
user to any device or instance: profile, credentials, deletion. Avatar and
banner colours look like appearance and are not, because other people see them.
A new presentation preference goes in Appearance, not in Account or in Desktop
(the browser shows the Desktop tab only as a download offer, so a preference
placed there would be unreachable outside the app).

## Motion preference

Cyberpunk's pre-login background includes `CyberpunkBackdrop`: a decorative
canvas with cursor-following light, circuit nodes, a perspective floor and a
bounded pulse trail. It paints only after mouse/pen input and clears after
1.48 seconds of inactivity. No React state updates occur per frame. The
render surface is capped at four million pixels; hidden tabs and window blur
stop drawing. Coarse-pointer devices and either reduced-motion preference
disable the interaction. The canvas never intercepts form input.

Account profiles offer classic, neon, orbit and hologram presets. The shared
`profileStyle` follows the account across devices and federation. `Avatar`
renders a decorative, non-interactive frame; `.profile-banner` renders the
matching banner treatment. Preset animation respects reduced-motion settings.
GIF avatars and banners bypass canvas cropping to keep every original frame.

**Avatar decorations** (`components/ui/AvatarDecoration.tsx`, art in the lazily
loaded `avatarDecorationArt.tsx`): original SVG in a 120x120 viewBox whose
centre circle (r=50) is the avatar. `Avatar` draws `AvatarDecorationOverlay`
(`.avatar-decoration`) absolutely positioned at 1.2x its outer size (ring
included), centred, with `pointer-events: none` and `aria-hidden`, so layout
size never changes. Rules:
- Drawn only when the avatar is at least 32px (`MIN_DECORATED_AVATAR_SIZE`).
- `data-decoration-motion`: `hover` (default; lists, paused until the avatar
  or its `.group` row is hovered), `always` (profile popout, profile modal,
  settings preview), `static` (reduced motion). `decoration={false}` opts out.
- Reduced motion (system `prefers-reduced-motion` or `data-motion="reduced"`)
  stops every decoration animation; `useMotionReduced()` also renders `static`.
- Colours come from the `--accent-*` tokens only.
The picker (`AvatarDecorationSection`, below the profile style section in
Account settings) is a native radio group (arrow keys, Space) with a live
48px preview per option.

**Profile badges** (`components/ui/ProfileBadges.tsx`): a row of 18px original
SVG icons at the top right of the profile popout and modal banner area
(`.profile-badges`, `.profile-badge` with a focus ring). Every icon is
focusable, has `role="img"` with "name: description" as its accessible name,
and shows a `Tooltip` on hover and keyboard focus (Tooltip now opens on focus
and sets `role="tooltip"`). Unknown ids are skipped; no row renders when none
remain. Icons use accent tokens; `BadgeIcon` is reused by the admin editor.

Appearance includes **Reduce animations**, stored on this device under
`axon-motion`. `initializeMotion()` applies `data-motion` before React mounts.
The explicit reduction shortens animations to one finite frame and disables
transitions; it preserves `animationend` cleanup. The operating system's
`prefers-reduced-motion` remains respected regardless of the local toggle.

## Themes

The colour theme is a device-local Appearance preference, like interface
scale. `themeStore` (`stores/themeStore.ts`) persists it under
`backspace-theme`; unknown or missing stored values fall back to `cyberpunk`,
the default. `index.html` ships `<html data-theme="cyberpunk">` and the
default `theme-color`/PWA colours `#08080e`, so first paint already matches.
`initializeTheme()` (`platform/theme.ts`, called from `main.tsx` before React
mounts) writes it to `<html data-theme>` and to `<meta name="theme-color">`,
so it already holds on the login screen. The picker is `ThemeSection` in the
Appearance panel.

| Id | Name | Character |
|----|------|-----------|
| `cyberpunk` (default) | Cyberpunk | "Neon Noir": layered ink-blue surfaces, petrol-blue actions, cyan focus and labels, magenta location markers. Monospace section labels give the interface a terminal rhythm; restrained illuminated edges distinguish controls and glass overlays. White action labels exceed 6.3:1 in every state; tertiary text reaches 6.37:1 on the brightest surface. The auth stage uses slow cyan/magenta light over a sparse grid. Motion respects the system and the local reduction preference. |
| `cinema` | Cinema | Axon's original "Sessão de cinema": the `:root` tokens in `globals.css`. |

A theme is only a block of token overrides,
`:root[data-theme="<id>"] { … }`, in `globals.css` next to `:root`. Rules for
adding one:

- Override the whole token contract (every variable in `:root` that carries a
  colour), so no warm value leaks into another palette.
- Keep the `:root` contrast guarantees and state the measured ratios in the
  block's comment: white on `--accent-primary` and its hover/active at 4.5:1
  or more, every text tier at 4.5:1 or more on `--bg-elevated`.
- Components never branch on the theme. A theme-specific flourish is a CSS
  rule scoped by `:root[data-theme="<id>"]`, like the cyberpunk `.glass-bubble`.
- Add the id to `THEMES`, its `THEME_CHROME_COLOR` (its `--bg-base`), its
  picker swatch in `ThemeSection` (literal colours, since a card previews a
  theme that is not active), and `settings:theme.options.<id>` in every locale.

The call mini window copies `<html>` attributes, so it follows the theme.

## Interface scale

Appearance settings include a device-local interface scale: 50–250% in 25% steps,
default/reset 100%. `interfaceScaleStore` persists the percentage under
`backspace-interface-scale`; unsupported stored values fall back to 100%.
`main.tsx` applies it before mounting React, including auth pages and portals.
English, German, and Russian labels live in the `settings` namespace.

50% is an opt-in density setting, not a recommended reading size: common 10–11px
labels render at only 5–5.5px. The former 75% floor kept those labels at
7.5–8.25px; the lower floor accommodates users who want more content on screen,
but going lower would further compromise legibility. Default/reset remains 100%.

The web and Electron clients share root CSS `zoom`. This is independent of the
browser's own zoom controls. CSS viewport units do **not** compensate for CSS
zoom, so viewport-constrained surfaces use `--app-vh`, `--app-dvh`, and `--app-vw`
(one viewport unit divided by `--interface-scale`). Tailwind's `h-screen` and
`min-h-screen` use the same units. Keep Electron's title-bar reservation in
physical pixels using the shared `--titlebar-inset` (33px divided by the scale
under Electron, zero in the browser). `App`, `SpaceSidebar` and `ImagePreview`
must all use this property rather than separate fixed offsets.

Safe-area and keyboard offsets use `--safe-top`, `--safe-bottom`, and
`--keyboard-inset`, which divide the corresponding environment lengths by the
scale. The viewport-token test rejects raw viewport units and environment
functions outside these definitions in production source.

`initializeInterfaceScale` updates `html[data-viewport="mobile|desktop"]` on
resize and scale changes using the same predicate as AppLayout: mobile below
768 layout pixels **or** below 600 unscaled viewport pixels (`window.innerWidth`).
The narrow-viewport guard keeps 390–430px phones in MobileShell even at 50%,
when their effective layout width is 780–860px. Wider windows retain the scaled
768px breakpoint; 600px is the first width eligible for desktop at 50%.

The guard also decides the outcome at 75%, not only at the new floor: it applies
at any scale at or below 78.125%, so a 576–599px window renders MobileShell where
the scaled breakpoint alone would have kept the desktop grid. That is intended.
A physically narrow viewport is mobile regardless of scale; gating the guard on
scale would reintroduce the scale-driven shell flip it exists to prevent.

Use the `desktop:` Tailwind variant for app-shell responsiveness; raw media
queries ignore root zoom. Auth pages without a JS layout branch may keep `md:`.
When scale moves the appearance panel into MobileShell, route reconstruction
places the current channel below settings and remains idempotent in StrictMode.

`ImageCropModal` cancels root zoom only on the cropper container with
`zoom: calc(1 / var(--interface-scale, 1))`. react-easy-crop mixes visual DOM
measurements and pointer deltas with CSS pixels, so this subtree must operate
at effective 100%. The surrounding dialog controls retain the interface scale.
Validate both dragging and the exported crop pixels when changing this boundary.

DOM rectangles and pointer coordinates are visual pixels. Convert them with
`layoutPixels` / `layoutRect` before assigning CSS positions, sizes, or drag
offsets. `computeFloatingPosition` accepts visual rectangles and dimensions and
returns layout coordinates; its callers must not pre-convert them. Pure hit
tests comparing two visual coordinates do not need conversion.
For anchors created from layout constants, convert with `visualPixels` before
calling `pointAnchor` so floating-position conversion does not shrink them twice.

Changing scale dispatches `resize` to update floating surfaces and the effective
mobile breakpoint. The account settings stay accessible when crossing that
breakpoint. Native browser zoom and pinch gestures retain their normal behavior.

---

## Color Palette

Warm projection-room charcoal. Values are RGB channels so Tailwind opacity
modifiers work (`bg-accent-rose/10`).

### Matte Surfaces (CSS vars, RGB channels)
| Var | Value | Role |
|-----|-------|------|
| `--bg-base` | `15 13 11` | App background, the dark room |
| `--bg-channel` | `29 25 21` | Channel sidebar, member list |
| `--bg-chat` | `20 17 15` | Chat area |
| `--bg-members` | `29 25 21` | Member list |
| `--bg-elevated` | `42 36 30` | Static structural panels only; the lightest matte surface |
| `--bg-input` | `17 15 13` | Input backgrounds (sunken) |
| `--bg-overlay` | `rgba(8,6,5,.88)` | Overlay backgrounds |

### Accents, warmed toward the projector lamp
`--accent-mint`, `--accent-peach`, `--accent-lavender`, `--accent-sky`, `--accent-amber` (`232 165 75`, the projector amber), `--accent-rose`, `--accent-coral`

### Primary Action
`--accent-primary` (`164 94 32`, copper), `--accent-primary-hover` (`172 99 36`), `--accent-primary-active` (`150 85 28`).

Copper is a **fill**, never a text colour. White on it measures 5.00:1
(hover 4.60:1, active 5.81:1). As text on the dark surfaces it reaches only
about 3.5:1, so links and accent text use `--text-link` (`text-txt-link`),
which is the warm amber `236 180 104`.

### Text Hierarchy
`--text-primary`, `--text-secondary`, `--text-tertiary`, `--text-category`, `--text-message`, `--text-link`, `--text-positive`, `--text-warning`, `--text-danger`

Every text tier clears WCAG AA (4.5:1) on every matte surface it is used
on, down to `--bg-elevated`. Measured ratios (WCAG 2 relative luminance):

| Token | Value | on chat | on channel | on elevated |
|-------|-------|---------|------------|-------------|
| `--text-primary` | `239 232 222` | 15.46 | 14.36 | 12.61 |
| `--text-message` | `226 218 205` | 13.56 | 12.60 | 11.06 |
| `--text-secondary` | `182 172 158` | 8.40 | 7.81 | 6.85 |
| `--text-tertiary` | `150 140 126` | 5.69 | 5.28 | 4.64 |
| `--text-category` | `160 144 120` | 6.05 | 5.62 | 4.93 |
| `--text-link` | `236 180 104` | 10.11 | 9.40 | 8.25 |
| `--text-danger` | `226 124 112` | 6.58 | 6.11 | 5.37 |
| white on `--notification` | `194 82 74` | | | 4.57 (badge) |

`--text-category` is the warm brass of a marquee's unlit bulbs: it is not
dimmer than tertiary, it separates by tint, capitals and tracking. Do not
put tertiary text at reduced opacity (`text-txt-tertiary/60`): that drops it
under 4.5:1. Reserve alpha for icons and disabled states.

### Light and focus
| Var | Value | Role |
|-----|-------|------|
| `--focus-ring` | `232 165 75` | Keyboard focus (`:focus-visible`) everywhere |
| `--marquee` | `232 165 75` | A lit selection: the active channel, the current space, your own reaction, a control that is on. Used as a thin bar, a glow and a low-alpha wash, never as a fill |
| `--beam` | `255 214 160` | The projector's light. Only at very low alpha (hairlines, the auth beam, the stage glow, resting rings), so a wide gradient reads as light, not as colour |

Tailwind exposes them as `focus`, `marquee` and `beam` (`ring-focus`,
`bg-marquee/10`, `border-beam/[0.06]`), and `--text-category` as
`text-txt-category`.

### Colour rule
Never write a literal colour in a component. Use a token, or add a
documented one to `:root` in `globals.css`. The only literals left are
third-party syntaxes that cannot read a variable (emoji-mart's
comma-separated channels mirror `--bg-chat`, `--bg-input`, `--text-message`
and `--accent-amber`; change them together), user data (role and avatar
colours) and the error boundary in `main.tsx`, which must render without
the stylesheet. Mention and owner-name colours are CSS colours
(`rgb(var(--...))`), tinted with `color-mix()`.

### Interactive States
`--interactive-hover`, `--interactive-active`, `--interactive-selected`, `--interactive-muted`

### Status
`--status-online`, `--status-idle`, `--status-dnd`, `--status-offline`

---

## Brand

The Axon mark is a neuron: a soma with its nucleus, three dendrites on the
left (the outer two with a side branch), a myelinated axon (two sheaths with
a node of Ranvier between them) and a three-bouton terminal on the right. On
UI surfaces it is flat ice cyan `#7fe0f5` on dark ground, or white on a
filled tile; inline (`AxonMark`) it takes `currentColor`. The small variant
(`mark-small.svg`, `mark-tray.svg`, `app-icon-small.svg`) drops the side
branches and the node gap and thickens every stroke for 16-32px. The
app-icon family is an ink badge (vertical gradient `#1a1630` to `#07060e`,
a cyan glow behind the soma, an orchid glow behind the terminal, a hairline
cyan edge) carrying the mark in a gradient `#c9f6ff` → `#7fe0ff` → `#c58cff`
in one user-space gradient across the whole glyph.

In the web client the mark is `AxonMark` (`components/ui/AxonMark.tsx`):
the geometry of `assets/brand/mark.svg`, cropped to the artwork and drawn in
`currentColor`. The auth lockup is `AxonMark` plus the app name in Fraunces
and the tagline in `.label-caps`.

The paragraphs below describe the icon pipeline inherited from Axon.
Its file names, generators and platform framing rules still apply; where it
names the backspace glyph, lavender `#7c6cf6` or the plum ground, read the
neuron mark, ice cyan and the ink badge above (`PLUM_GRADIENT_*` in
`gen-icons.mjs` carry the ink badge colours).

Vector masters live in `assets/brand/`;
every app icon, favicon, tray icon and social preview is generated from
them, never hand-edited.

The brand splits by surface, not by file type. UI surfaces (the site
header, the in-app sidebar tile, favicons, and all tray icons) stay
flat: a single flat fill, `#7c6cf6` on dark grounds or `#ffffff` on a
lavender tile or badge shape, no gradient, stroke, glow, shadow, blur or
blend anywhere the mark appears. The app-icon family, meaning every
output where the OS shows this app as one launchable icon (dock,
taskbar, Start menu, Alt-Tab, PWA install, iOS home screen, the
maskable Android icon), is dimensional: the contributor's original
badge composition, recoloured to the lavender system. The badge is a
rounded rectangle with a corner radius of 22.37% of its side (Apple's
own template radius, not the contributor's original ~36% squircle) on
a vertical gradient from `#2a2740` (top) to `#12101d` (bottom), called
"plum", carrying a drop shadow, an inner shadow and a soft-light stroke
overlay; the glyph inside it is a white-to-`#7c6cf6` gradient, not a
flat fill.

On macOS specifically, the badge also sits on Apple's icon grid: the
visible artwork occupies an 824px square centred on a 1024 canvas (a
transparent margin of 100px each side), matching how every other Dock
icon is framed. `packages/desktop/build/icon.icns` and
`packages/desktop/build/icon.png` (the dev-mode Dock icon) are the only
two outputs that carry this margin; every other app-icon output
(Windows `.ico`, Linux `build/icons/*`, PWA `icon-192`/`icon-512`, the
in-app `logo.png`, `apple-touch-icon.png`, the maskable icon,
`app-icon-1024.png`) renders full-bleed to the badge's own edge, because
those platforms apply their own icon framing. See `macIconPng` in
`scripts/gen-icons.mjs`.

| Master | Feeds |
|--------|-------|
| `app-icon.svg` | App icon outputs above 32px: the dimensional badge (plum gradient, filters, stroke overlay, 22.37%-radius corners) plus the white-to-`#7c6cf6` gradient glyph |
| `app-icon-small.svg` | App icon outputs at 16/32px (bolder, simplified mark, same dimensional badge geometry) |
| `mark-icon.svg` | The bare gradient glyph alone, transparent, no badge: the PWA maskable icon's inner mark and the social preview |
| `mark.svg` | Standalone flat-lavender renders on dark UI-surface grounds |
| `mark-small.svg` | Favicons, the colour tray icons (Windows `.ico`, Linux PNG; glyph inset in the tray cell and centred by alpha centroid), and any standalone render at 32px or smaller (flat) |
| `mark-mono-light.svg` | `packages/web/public/icons/logo-mark.svg` (byte copy): the flat white glyph, for the in-app sidebar's lavender home tile |
| `mark-tray.svg` | The macOS menu-bar template tray icon: a 16px silhouette on an 18x22 canvas (36x44 @2x), centred by alpha centroid so it sits and spaces like the system's own menu-bar glyphs |
| `mark-mono-dark.svg` | Mono silhouette master; no pipeline output today |

Regenerate icons with `pnpm gen-icons`; regenerate the social preview with
`pnpm gen-social-preview`. Icon generation reads only from `assets/brand/`.
The social preview also reads `scripts/social-preview.html` and the two
webfonts in `site/assets/` (`fabio-xm-variable.ttf`, `dm-sans.woff2`)
alongside the mark; its output is stable per Chrome build and font
rasteriser, not per lockfile, so a Chrome or font upgrade can shift it
even with no dependency change. See `scripts/gen-icons.README.md` and
`docs/systems/desktop.md` for the full matrix.

The brand primary is `#7c6cf6`. It is a web/app/desktop primary, not a
pastel accent, and is exposed as `--accent-primary` (see Color Palette
above). The plum gradient (`#2a2740`/`#12101d`) exists only as the
app-icon family's ground; it is not a UI surface colour and has no CSS
variable.

---

## Surface Material Tiers

| Tier | Class | When to Use |
|------|-------|-------------|
| Structural | `bg-surface-*` | Permanent layout (sidebars, chat, member list) |
| Strip | `.glass-strip` | Persistent edge chrome (space sidebar) |
| Bubble | `.glass-bubble` | Persistent floating controls (voice bar, **chat composer**, voice mini-bar). Chat composer is a floating bubble on **both** desktop and mobile (`position: absolute`, sits above the message-list scroll area; messages scroll behind it). On mobile, its `bottom` value is driven by `useVisualViewportInset()` so it lifts above the iOS soft keyboard when one is open. See `docs/systems/mobile-ui.md` "Floating Composer" for the full pattern. |
| Popover | `.glass` | Small floating surfaces (context menus, popovers, tooltips) |
| Tray dropdown | `.glass` (popover) | `TransferIndicator` global panel — anchored under the channel-header icon. |
| Modal | `.glass-modal` | Large center-screen dialogs |
| Pill | `.glass-pill` | Inline decorations (reactions, tags) |
| Pill (own) | `.glass-pill-mine` | User's own reaction, lit with `--marquee` (amber wash and hairline) |
| Pill (super) | `.reaction-pill-super` | A super reaction pill, on top of `.glass-pill`: a pink→lavender→sky wash and a masked gradient ring (`::before`) that drifts with `superReactionRing` (5 s); thicker with `.glass-pill-mine`. `.reaction-pill-sparkle` colors the sparkle after the count, `.reaction-super-label` the tooltip line. Under reduced motion (media query or `data-motion="reduced"`) the ring stands still. The burst is drawn in `#super-reaction-overlay` (fixed, z 450, `pointer-events: none`) by the lazy `superReactionBurst.ts` |

**Rule:** If it floats above the content plane, it's glass. Never use `bg-surface-elevated` for floating/overlay elements.

**Modal backdrops:** `bg-black/50` — light enough for glass blur to show through.

**Portal target — `usePortalContainer()`:** Every overlay (context menu, tooltip, popover, modal, screen-share picker) MUST portal through `usePortalContainer()` (`packages/web/src/hooks/usePortalContainer.ts`) instead of hard-coding `document.body`. The hook returns `document.fullscreenElement ?? document.body` and re-renders subscribers on `fullscreenchange`. Without this, anything portaled while an element (e.g. the voice container in fullscreen mode) is in the browser's Fullscreen API top-layer is rendered outside that layer and is invisible. Components mounted at App root that render with `fixed inset-0` (not just portals) must also portal through this hook for the same reason.

### Glass Material Properties
```css
.glass {
  backdrop-filter: blur(20px) saturate(120%);
  background: var(--glass-bg);            /* rgba(26, 22, 18, 0.55) */
  border: 1px solid var(--glass-border);  /* rgba(255, 230, 200, 0.07) */
}
.glass-modal {
  /* var(--glass-modal-bg): 86% opacity, stronger shadow */
}
.glass-pill {
  backdrop-filter: blur(12px) saturate(110%);
}
```

**Vendor prefix order is load-bearing.** In `globals.css`, write `-webkit-backdrop-filter` **first** and the unprefixed `backdrop-filter` **last**. Vite 8 minifies CSS with Lightning CSS, which folds a prefixed and an unprefixed declaration of the same property into one and keeps whichever came last. With the unprefixed line first, the build ships only `-webkit-backdrop-filter`, which Firefox does not implement, so every glass surface loses its blur there with nothing in the console. The same order applies to any other property written in both forms.

---

## Input Tiers

All defined in `globals.css`. No resting border — sunken `surface-input` background provides differentiation.

| Tier | Class | When to Use | Focus |
|------|-------|-------------|-------|
| Standard | `.input-standard` | Form fields in modals, settings, auth | `ring-2` primary |
| Search | `.input-search` | Search bars, filter inputs | `ring-1` primary |
| Embedded | `.input-embedded` | Inside glass (chat input, search popover) | none |
| Danger | `.input-danger` | Destructive confirmations | `ring-2` rose |

Override padding/size with utilities: `input-standard w-full py-2.5`

### iOS Auto-Zoom Suppression

iOS Safari auto-zooms (and shifts the viewport right) on input focus when the computed `font-size` is below 16px. The `@media (max-width: 767px)` block in `globals.css` bumps every input tier — and bare `<input>`/`<textarea>`/`<select>` plus `[contenteditable]` — to `font-size: 16px !important`.

`!important` is required because Tailwind utilities like `text-[15px]` (used on the chat composer textarea) and `text-sm` (used on form fields) are emitted in the `@layer utilities` block, which comes after `@layer components` in the cascade and would otherwise override the input-tier rules. There is no legitimate reason to use a `<16px` font-size on a mobile input, so the override is universally correct.

When introducing a new input or contenteditable surface, no extra work is needed — the global rule covers it.

---

## Type scale

One scale for the whole app, defined as Tailwind font sizes:

| Class | Size / line | Use |
|-------|-------------|-----|
| `text-caps` | 11 / 16, tracking .09em | Category headers, eyebrows, field labels (through `.label-caps`) |
| `text-meta` | 12 / 16 | Timestamps, counts, helper text |
| `text-body` | 15 / 22 | Message text, the composer, welcome copy |
| `text-heading` | 17 / 24 | Panel and section headings, event titles, empty-state titles |
| `text-title` | 22 / 28 | Modal and settings-panel titles (Fraunces) |
| `text-display` | 34 / 40 | Welcome heroes, the invite's space name (Fraunces) |

- **Fraunces only for titles.** `h1`, `h2` and `.font-display` get it
  (base rule in `globals.css`); everything else is Figtree. Titles that are
  not headings (the space name in the sidebar header, the film title on the
  stage) use `font-display`.
- **Capitals are a role, not a style.** `.label-caps` (11px, semibold,
  .09em tracking, uppercase; colour from the caller) for category headers
  and eyebrows; `.field-label` (`.label-caps` in `--text-secondary`, block,
  8px above its input) for form labels. Do not hand-roll
  `text-[11px] uppercase tracking-wider`.
- **Tabular numerals wherever digits align or tick**: timestamps, call
  timers, RSVP counts, reaction counts, the player's time, the date rule
  (`tabular-nums`).
- `text-balance` on short centred headings and empty-state lines.

## Light: rows, buttons, controls

| Class | What it is |
|-------|------------|
| `.nav-row` / `.nav-row-active` / `.nav-row-icon` | Navigation rows (channels, voice channels, the home list, settings tabs). Resting rows are unlit; hover warms them; the current row is lit like a marquee: a 3px `--marquee` bar with a glow at the leading edge and a wash of the same light fading across the row, its icon in the lamp colour. No fill. |
| `.btn-primary` | The copper action: white label, a hairline of `--beam` along the top edge, lighter on hover, deeper on press. Size and radius come from the caller. |
| `.btn-quiet` | The secondary action beside it: no fill until hover. |
| `.control-btn` (+ `-solid`, `-open`, `-on`, `-alert`, `-held`, `-leave`) | The one round control for calls and screenings: the voice control bar (`-solid` discs, 40px), the watch party player bar, the stream cinema pill, the audience toggles and the dark-room switch (36px). `-on` lights the lamp (camera, screen share, audience strip, dark room, watch together); `-open` marks an open panel (chat, soundboard, reactions); `-alert` is muted/deafened by you; `-held` is held by the space; `-leave` hangs up. |
| `.speaking-ring` | The one speaking indicator: 2px `--status-online` plus a short halo. Voice tiles, audience seats and avatars in voice rows all use it. |
| `.date-rule` | The divider between days: the date in small capitals between two hairlines of `--beam`. |
| `.composer-pill` | Added to the chat composer's `.glass-bubble`: it warms (marquee border and halo) while you type, since `.input-embedded` has no ring of its own. |
| `.auth-stage` / `.auth-card` | The pre-login stage (see below). |

A voice channel with people in it is **in session**: `VoiceChannel` sets
`data-live`, its speaker icon takes the lamp colour and the running time
sits in an amber chip.

## Pre-login stage

`AuthShell` (`components/auth/AuthShell.tsx`) is the stage for login,
register and the invite page (`JoinPage`), including its loading and
invalid states. `.auth-stage` paints the dark room and, on fixed
pseudo-elements, the projector: a hot spot above the top edge, a cone of
`--beam` spreading toward the form and a vignette closing the corners. The
cone flickers very slowly (`projectorFlicker`, 9s) and holds still under
`prefers-reduced-motion`. `.auth-card` is the screen in the light: a
gradient of `--bg-elevated` into `--bg-channel`, a `--glass-border` edge and
a bright hairline where the beam lands on its top edge (solid
`--bg-elevated` under reduced transparency). `AuthHeading` sets the title
in Fraunces (30px, balanced) with one line of welcome beneath. Inputs are
`.input-standard` with `rounded-lg`; labels are `.field-label`, tied to
their inputs with `htmlFor`.

## Empty states

`EmptyState` (`components/ui/EmptyState.tsx`): a lamp-lit icon disc, a
Fraunces title, one line of text and an optional action; `compact` for
popovers. Used by the agenda, the empty voice room and the soundboard.
Empty copy speaks like the club ("Nenhuma sessão marcada. Que tal uma
noite de filme?"), in every language, never placeholder text. Loading
skeletons (`.skeleton`) sweep a warm `--beam` light and stop under reduced
motion.

## Accessibility

- **Focus.** The base layer removes the outline for pointer focus and draws
  `2px solid --focus-ring` with a 2px offset for `:focus-visible` on
  everything (`!important`, so `outline-none` utilities cannot hide it).
  Fields with their own ring (the input tiers), `.cinema-range`,
  contenteditable and script-focused containers (`tabindex="-1"`) opt out.
  Inline rings use `ring-focus`, never `ring-accent-primary`.
- **Contrast.** See the text table above; check new pairs before adding
  them.
- **Reduced motion.** No beam flicker, glow breathing, rising reactions,
  pulsing live dots (`motion-reduce:animate-none`), hover scaling or row
  transitions.
- **Reduced transparency.** Every glass tier, `.glass-pill-mine` and
  `.auth-card` fall back to solid surfaces.

## Unread and attention indicators

| Colour | Meaning | Used by |
|--------|---------|---------|
| `accent-rose` / `bg-notification` | Someone is waiting on you: unread messages, mentions, pending friend requests | channel unread dots, mobile bottom-nav badges |
| `accent-amber` | Informational, no one is blocked: an available instance update, pending federation approvals | settings tab and sidebar badges |

A settings section carries a count (`SettingsSection.badgeCount`) when the number
matters, or a dot (`SettingsSection.badgeDot`) when only the existence does. Both
render in `SettingsTabBar` and in the desktop sidebar sub-links.

Exception: the mobile bottom-nav "You" tab (`MobileBottomNav.tsx`) ORs the
update dot into its existing rose dot rather than showing a separate amber
one. That tab already means "something of yours needs attention" for incoming
friend/DM activity, and splitting one dot into two colours by cause would read
worse than a single dot with mixed causes — this is a deliberate exception to
the amber-means-update rule above, not a bug.

---

## Layout

3-column grid: 312px channel sidebar | main content | 240px members sidebar
Glass server strip overlays left 72px of channel sidebar.
Channel sidebar fully opaque with gradient at left edge feeding glass.

Card lists (Explore's Inner and Outer Space sections, the Friends page's
discover list) share one class, `.card-grid` in `globals.css`: one full-width
column below the desktop breakpoint, and above it
`repeat(auto-fill, minmax(min(100%, 280px), 1fr))` with a 1rem gap. It is
`auto-fill` and not `auto-fit` on purpose, because `auto-fit` collapses the
empty tracks and stretches a list holding a single card over the whole row.
Any new card list uses this class rather than its own template.

---

## Shadows

| Name | Use |
|------|-----|
| `header` | Top bars |
| `elevation-low` | Subtle lift |
| `elevation-high` | Dropdowns, popovers |
| `glass` | Glass surfaces |
| `input` | Input fields |

---

## Animations

### Core
`fadeIn`, `slideUp`, `slideDown`, `typingFadeIn`, `gradientPulse`, `shimmer` (skeleton loading), `projectorFlicker` (the auth beam)

### Search and jump
`message-jump-flash` (class `.message-jump-highlight`: the row a search result or reply preview jumped to), `stepForward`, `stepBack`

### Call
`callRippleLiquid`, `callGlowSoft`, `callRefraction`, `callButtonBreath`

### Cinema
`cinemaGlowBreath` (the dark-room glow behind `.cinema-frame`), `cinemaReactionFloat` (a reaction rising through the stage), `cinemaReactionFade` (its reduced-motion replacement, in place)

### Mobile
`mobile-screen-enter`, `mobile-screen-enter-active`, `mobile-screen-exit-active`, `slide-up-sheet`

### Skeleton Loading
`.skeleton`, `.skeleton-circle`, `.skeleton-bar`, `.skeleton-block`

---

## Cinema stage

The voice view's **stage** is whatever fills it while the rest of the call
sits in the members strip: a watch party player (`WatchPartyStage`) or a
focused screen share (`StreamCinemaStage` in `VoiceGrid`). Both sit in
`CinemaStageFrame`, which carries the floating reactions and, in dark room,
the frame. Behaviour and protocol: voice.md, "Cinema Mode".

| Element | Material / class | Notes |
|---|---|---|
| Stage controls (player bar, stream cinema pill) | `.glass-bubble` holding `.control-btn` buttons | Persistent floating controls, the same control as the voice bar. Carry `data-voice-chrome`, so a resting pointer keeps them up. |
| Reaction row | `.glass-pill` | Inline decoration over the video. |
| "Watch together" dialog | `.glass-modal` over `bg-black/50`, inputs `.input-standard` | Portalled through `usePortalContainer` so it opens over the fullscreen call. |
| Title band, status overlays | `bg-gradient-to-b from-black/75` over the video | Same treatment as the stream tile caption: text over video, not a surface. |
| Seek and volume sliders | `.cinema-range` | Track from `--text-primary`, thumb and focus ring from `--accent-primary`. |
| Audience strip (cameras beside the stage) | `.cinema-audience` row or column of `.cinema-audience-seat` tiles (`rounded-xl`, `bg-surface-channel`, 4:3, a `--beam` resting ring, `.speaking-ring` while speaking, as on the voice tiles); the camera-off count is a `.glass-pill` chip | Below the stage (84 px tall) or to its right (132 px wide), by the viewer's choice. Names on hover/focus. |

**Idle rule.** Stage controls show on pointer movement or any key press and
hide after `CINEMA_REVEAL_IDLE_MS` (3 s) while the video plays; they stay up
while paused, ended, failed or waiting for a click, and while focus is inside
them. Touch: a tap reveals, it does not toggle playback.

**Dark room ("Sala escura").** A device-local Appearance preference
(`cinemaStore`, key `backspace-cinema`), switchable from Appearance settings
and from every stage, in effect only while there is a stage:

- `html[data-dark-room]` (set by `useDarkRoomDocumentFlag`) drives everything.
- `.dark-room-recede` marks surrounding UI that dims and desaturates
  (sidebars, right panel, voice chat panel, members strip) and returns under
  the pointer or focus. Anything new around the stage that should recede gets
  this class; nothing else is needed.
- `.cinema-room` darkens the voice view behind the stage into a vignette.
- `.cinema-frame` gives the stage a ring and an ambient glow, both from
  `--accent-primary` (never a literal colour), so a re-theme re-tints them.
  It isolates its own stacking context so the glow pseudo-element sits behind
  the video and above the room.
- The voice header recedes in place and `VoiceControlBar` follows the idle
  rule (`idleChrome`).
- The audience strip does not recede: its seats dim to 45 % and come back to
  full opacity while their participant speaks, or for the whole strip on hover
  or focus.

**Reduced motion.** `prefers-reduced-motion: reduce` removes the glow
breathing and every cinema transition, and replaces the rising reactions with
an in-place fade. Reactions are `aria-hidden`; they repeat no information.

---

## Utility Classes

- `.no-scrollbar` — Hides scrollbars
- `.scrollbar-thin` — 4px thin scrollbars
- `.rounded-inherit` — Inherits border radius
- `.titlebar-drag` / `.titlebar-no-drag` — Electron window drag
- `.call-refraction` — Light shimmer overlay for call UI
- `.dark-room-recede`, `.cinema-room`, `.cinema-frame`, `.cinema-range`, `.cinema-reaction-layer`, `.cinema-reaction`, `.cinema-audience`, `.cinema-audience-seat` — cinema stage and dark room (see "Cinema stage")
- `.label-caps`, `.field-label` — type roles (see "Type scale")
- `.nav-row`, `.btn-primary`, `.btn-quiet`, `.control-btn*`, `.speaking-ring`, `.date-rule`, `.composer-pill` — light and controls (see "Light: rows, buttons, controls")
- `.auth-stage`, `.auth-card` — the pre-login stage

---

## Primitives

### Radial Progress Ring

Used in `AttachmentProgress` overlays inside the optimistic bubble and the staged-files row. Implementation:

```css
background: conic-gradient(rgba(180, 220, 200, .85) <pct>%, rgba(255, 255, 255, .15) <pct>%);
```

Inner disk uses `bg-surface-overlay` to sit visually above the underlying tile thumbnail. Failed-state ring uses `bg-accent-rose/30`.

### AvatarStack

Reusable group-DM identity widget at `packages/web/src/components/ui/AvatarStack.tsx`. Replaces the bespoke inline avatar logic that previously lived in `DmListItem`. Single source of truth for any rendered group-DM identity slot — sidebar rows, chat header, welcome header, settings modal hero, and mobile equivalents all consume it.

```ts
interface AvatarStackProps {
  members: User[];                        // already filtered to "other" members
  size: number;                           // outer box edge length in px (24, 32, 40, 56, 80)
  border: 'channel' | 'chat' | 'modal';   // surface tier the stack sits on; controls tile border color
  iconUrl?: string | null;                // when set, renders the icon as a single image and ignores the stack
}
```

**Layout rules** (chosen by `members.length`, ignored entirely when `iconUrl` is set):

| Member count | Layout | `data-avatar-stack-layout` |
|---|---|---|
| 0 | Empty placeholder + small 12×12 group badge bottom-right | — |
| 1 | Single avatar centered in the box + 12×12 group badge bottom-right (distinguishes a 1-other-member group from a 1-on-1 DM) | — |
| 2 | Two avatars at 70% size with a 30% offset overlap (z-stacked) | `overlap` |
| 3 | Equilateral-triangle huddle: three 62%-size tiles arranged radially (top, bottom-right, bottom-left), neighbors overlap | `triangle` |
| 4 | Diamond huddle: four 58%-size tiles at the four cardinal points (top, right, bottom, left), neighbors overlap | `diamond` |
| 5-10 | Diamond huddle: three 58%-size tiles at the top/right/left points + a `+N` overflow tile occupying the bottom point, where `N = members.length - 3` | `diamond` |

**3+ member geometry.** Tiles are positioned radially around the box center on a circle of radius `R = (S − T) / 2`, where `S` is the box edge length and `T` is the tile size (`0.62·S` for 3 members, `0.58·S` for 4+). The first slot starts at `−90°` (top) and remaining slots are evenly spaced clockwise (`360° / slotCount` apart). This makes the farthest edges of each tile graze the box's bounding rect — no clipping, no wasted whitespace — and produces the same "huddle of overlapping faces" aesthetic as the 2-member overlap pattern at every member count. Z-index descends clockwise from the top slot so each tile tucks slightly under its clockwise neighbor (mirrors the 2-member case where the first tile sits on top of the second). The `+N` overflow tile always occupies the bottom diamond slot — reads as "more members behind these three" rather than "+N is one of the people".

`iconUrl` accepts a bare filename (resolved to `/api/uploads/<filename>`) or an absolute URL (`http`, `blob:`, `data:`, or `/`-prefixed) — passed through unchanged. When set, the entire box renders as a single rounded `<img>` filling the box.

**Status dots are deliberately omitted** regardless of member count — a group is a group. The 1-on-1 path keeps its presence dot via the direct `Avatar` component.

**Hooks-in-loop safety:** each rendered slot is its own `<AvatarTile>` component so `useCanonicalUserView` is called exactly once per slot, never inside a variable-length `.map()`.

### Avatar vs ProfileAvatar

Two components, one deliberate split:

| Component | Role |
|---|---|
| `Avatar` (`ui/Avatar.tsx`) | Purely presentational. Takes `user` for the gradient, avatar colour, `homeUserId` and status dot. Clicking it does nothing unless the caller passes `onClick`. |
| `ProfileAvatar` (`ui/ProfileAvatar.tsx`) | `Avatar` plus the profile card. Opens `UserProfilePopout` anchored to its own box, stops propagation so it wins over an enclosing row handler, and stays inert while `user` is undefined. |

**Rule:** an avatar is only a profile trigger when it is a `ProfileAvatar`. Never re-add an implicit "open the profile if a `user` prop is present" branch to `Avatar` — passing `user` is how *every* avatar gets its colour, so that branch silently turns the picture inside the profile card, the settings preview, the avatar-upload button and every row in a modal into a trigger. It also made the card re-anchor to its own picture and walk across the screen on repeated clicks (issue #37).

Use `ProfileAvatar` when the avatar is the primary way to reach that person's profile and nothing else owns the click. Use `Avatar` when an enclosing row, button or list item already handles clicks, or when the avatar depicts the surface it already sits on.

**Escalation chain.** Clicking a face always moves one step deeper, never sideways and never nowhere:

| Surface | Picture click |
|---|---|
| Member tile / row / message author | Opens the preview card (`UserProfilePopout`) |
| Preview card | Opens the full profile modal (`UserProfileModal`) and closes the card |
| Full profile modal | Nothing — this is the terminus |

The middle step matters: an inert picture on the preview card is a dead end that forces the user down to the *View Full Profile* link. What it must never do is reopen the card itself — that is the drift bug from issue #37.

### Floating placement

Every floating surface places itself with `computeFloatingPosition` (`hooks/useFloatingPosition.ts`): preferred side → flip when it would overflow → clamp into the viewport, with an 8px viewport padding.

- Components with a live anchor element use the `useFloatingPosition` hook (tooltips, mention/search popovers, voice popovers).
- Components opened from a store keep the anchor's **rect** instead of an element — `uiStore.openUserProfile(user, anchor, placement)` stores `AnchorRect` + `Placement`, and `UserProfilePopout` measures itself and places off that. `pointAnchor(x, y)` builds a zero-size rect for the rare caller with no anchor element.
- `align: 'start'` lines the surface's leading edge up with the anchor; the default centres it on the anchor.

**Callers never compute coordinates.** A surface that is handed a finished `{ top, left }` cannot account for its own measured size, and any caller-side constant (an assumed card height, a hardcoded sidebar width) drifts the moment the content or the layout changes.

**Tile geometry contract.** Each `AvatarTile` renders at `size × size` with a 2px border (`box-sizing: border-box` from Tailwind preflight), so its content area is `(size − 4) × (size − 4)`. The inner `Avatar` is sized to that content area (`size − 2 · TILE_BORDER_WIDTH`) and centered geometrically on the tile via `flex items-center justify-center`, **not** by inline-flow placement. Both corrections are required: sizing the Avatar to the outer dimensions overflows the padding box and gets clipped off-center (visible disc remains centered, but the avatar's contents — image crop, initials gradient + letter — anchor at the padding-edge top-left and visibly drift toward the lower-right of the visible disc); relying on `Avatar`'s `inline-flex` placement makes the Avatar drift vertically by whatever the inherited `line-height` adds, independent of border. `TILE_BORDER_WIDTH` is exported from `AvatarStack.tsx` as the single source of truth for the `border-2` width and must be updated in lockstep with any future change to that class.

**Border tiers:** the surface tier the stack sits on determines the tile border color (so the tiles cleanly separate from the panel they overlap). `channel` → `border-surface-channel` (sidebar); `chat` → `border-surface-chat` (chat area / welcome header / chat header); `modal` → `border-surface-elevated` (modal hero, mobile info-screen hero — there is no `surface-modal` token in `tailwind.config.js`).

**Usage sites** (all six call sites in the codebase):

| Site | Size | Border | Notes |
|---|---|---|---|
| `DmListItem.tsx` (sidebar row) | 32 | `channel` | Pinned to the DM sidebar; `iconUrl={dm.icon}` |
| `MessageList.tsx` `WelcomeHeader` (group-DM branch) | 80 | `chat` | Large hero on the empty-state header |
| `MainContent.tsx` chat header (group-DM branch) | 32 | `chat` | Replaces the people-icon for group DMs |
| `GroupDmSettings.tsx` (modal hero + member-row previews) | varies | `modal` | Modal Overview tab |
| `MobileGroupDmInfo.tsx` (pushed-screen hero) | 80 | `modal` | Mobile info screen hero |
| `MobileDmsScreen.tsx` (DM list rows) | 40 | `channel` | Mobile sidebar parity with desktop `DmListItem` |

Cyberpunk auth polish: the login stage includes static orbital rings, bounded pointer-driven particles across three depth planes, and moving floor packets. The card uses corner highlights and a focus-within border. Decoration never captures input; canvas still stops while idle and honors reduced motion. Mobile retains a quieter static orbit.
