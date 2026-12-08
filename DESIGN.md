# Sluice — Design Specification

> A local request-rewriting gateway that sits between a client and an upstream API.
> The UI is not a web dashboard. It is the **control panel of a precision instrument**:
> dense, quiet, legible at a glance, and honest about what it is doing.

---

## 1. Materiality & Physical Metaphor

**Metaphor: a bench instrument / a sluice gate.**

Sluice is a small, always-available Mac utility opened for seconds at a time. It should feel
machined, not marketed. Surfaces read as **anodized graphite** (dark) or **cool paper stock with
a faint blue-grey cast** (light). Edges are **hairlines**, not borders: 1 physical pixel, low
contrast, structural only. Elevation is achieved by *surface lightness*, never by drop shadows
on resting content; shadows are reserved for genuinely floating material (toasts, popovers,
the menu-bar-like segmented control thumb).

Nothing floats gratuitously. No pill-shaped badges on every row, no gradient hero, no decorative
illustration, no rounded-square icon tiles per section. One mark (the gate) and one accent.

The instrument reads left-to-right in three bands:

1. **Rail** — identity, power state, navigation. Fixed, calm, never scrolls.
2. **Stage** — the current surface: one job per screen.
3. **Status line** — live facts (port, upstream, requests) always in the same place.

Data is monospaced where it is a *reading* (ports, hosts, byte counts, latency, status codes,
tokens, paths) and set in the system UI face where it is *prose* (labels, explanations).

---

## 2. Color Palette & Material Tokens

Single accent. Everything else is a neutral. Accent means **"this is live / this is the action"**
and nothing else. Never use accent for decoration or for large fills.

| Token | Dark | Light | Role |
|---|---|---|---|
| `bg` | `#0B0D10` | `#F4F5F6` | window canvas (traffic-light region) |
| `surface` | `#13161A` | `#FFFFFF` | cards, rail |
| `surface-2` | `#191D22` | `#EDEFF1` | inset wells, hover |
| `surface-3` | `#20252B` | `#E4E7EA` | pressed, active controls |
| `line` | `rgba(255,255,255,.075)` | `rgba(9,12,16,.09)` | hairline separators |
| `line-strong` | `rgba(255,255,255,.16)` | `rgba(9,12,16,.18)` | input borders, focus well |
| `text` | `#E9EDF0` | `#14181C` | primary |
| `text-2` | `#A3ACB5` | `#5C656F` | secondary |
| `text-3` | `#6E7883` | `#8B949D` | tertiary / hints |
| `accent` | `#4FD1C5` | `#0F7C74` | live state, primary action |
| `accent-ink` | `#04201E` | `#FFFFFF` | text on accent |
| `ok` | `#4ADE80` | `#15803D` | success only |
| `warn` | `#F5B94A` | `#9A5B00` | caution, drift |
| `err` | `#F87171` | `#B42318` | failure, destructive |

Semantic fills are `color-mix(in oklab, var(--tone) 14%, transparent)` with a `28%` hairline —
never a saturated block. Status is **a dot plus a word**, never color alone.

Contrast: body text ≥ 7:1, secondary ≥ 4.5:1, hairlines are non-text. Accent on accent-ink ≥ 4.5:1.

---

## 3. Typographic Hierarchy & Budget

- **UI / prose:** `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif`
- **Readings / prose-code:** `ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace`
- Base 13px / 1.5. Dense but never below 11px for anything a user must read.
- Tabular numerals everywhere a number can change (`font-variant-numeric: tabular-nums`).

| Role | Size / weight / tracking |
|---|---|
| Window title (rail brand) | 13 / 600 / .2px |
| Page title | 20 / 600 / -.01em |
| Section label | 11 / 600 / .06em, uppercase, `text-3` |
| Body | 13 / 400 |
| Secondary | 12 / 400, `text-2` |
| Reading (mono) | 12 / 450, `text` or `text-2` |
| Footnote | 11 / 400, `text-2` |
| Big state readout | 28 / 600 / -.02em, mono for numbers |

Maximum three type sizes per card. No letter-spacing on lowercase Chinese text.

---

## 4. Spatial Layout & Grid Architecture

- Design canvas 1280×800; the real window is 980×680, min 760×560.
- **4px base grid**; spacing scale 2 / 4 / 6 / 8 / 12 / 16 / 20 / 24 / 32 / 40.
- Rail 228px (collapses to a 64px icon rail under 900px; bottom tab bar under 560px).
- Page gutter 28px desktop, 20px compact, 16px narrow. Content max-width 1080px, centered.
- Cards: radius 12px (controls 8px, pill 999px), padding 16–20px, gap 12px.
- One hairline per boundary. Never nested cards inside cards — use a well (`surface-2`) instead.
- Sticky page header: title + one primary action, 56px tall, hairline under.
- Master–detail (Upstreams) at ≥1080px: list 300px + editor fill; below: stacked.

### Motion language (binding)

All motion is a *state transition with an explanation*. One set of curves, one set of durations.

| Token | Value |
|---|---|
| `--dur-1` | 90ms — press, hover |
| `--dur-2` | 160ms — control state, icon swap |
| `--dur-3` | 220ms — reveal/collapse, view switch |
| `--dur-4` | 340ms — emphasis, count-up, page enter |
| `--ease-out` | `cubic-bezier(.22,1,.36,1)` |
| `--ease-in-out` | `cubic-bezier(.4,0,.2,1)` |
| `--ease-exit` | `cubic-bezier(.4,0,1,1)` |
| `--ease-spring` | `cubic-bezier(.34,1.4,.64,1)` — knob, check only |

Rules:

1. **Answer on press.** Every pressable element compresses to `scale(.97)` in 90ms and springs back.
2. **Appear with origin.** New material (editor, conditional field, toast) expands from where it
   came (grid-rows 0fr→1fr + opacity + 4px rise), never fades in from nowhere.
3. **Leave faster than arrive** (`--ease-exit`, 160ms) and collapse the space it held.
4. **Numbers tween**, 320ms, tabular-nums, never re-layout; integers step, never show decimals.
5. **Loading is a line, not a spinner field.** Indeterminate 2px accent line in the card header;
   first load may skeleton once, refreshes never flash empty.
6. **Success draws a check** (stroke-dashoffset 220ms); failure shakes the field ±2px, 2 cycles.
7. **Hover tint only** — no translate on rows (prevents jitter); row actions fade in.
8. **Live data never re-animates old rows.** New log rows enter at the top with a 160ms
   opacity+4px slide and a one-shot tint; existing rows are untouched.
9. **Everything interruptible**: transitions (not keyframes) for reversible states; re-pressing
   mid-flight retargets from the current computed value.
10. **Reduced motion**: `prefers-reduced-motion: reduce` ⇒ transforms and tweens off, opacity
    capped at 120ms, no auto-scroll, no count-up. Layout must be identical.

### Interaction laws

- **Press has an answer; press again takes it back.** Toggles flip optimistically and roll back
  with a visible reversal if the backend rejects.
- **Nothing that loses data is one press.** Delete and token regeneration arm in place, explain the
  consequence, and auto-disarm after 4s; Esc cancels.
- **Don't interrupt hands.** Preferences save on change (no Save button), with an inline "已保存"
  acknowledgment. The editor traps only what it must: Esc closes, ⌘S saves.
- **Self-explaining.** Every icon has a tooltip; every dangerous control states its effect next to
  it; every empty state says what to do next; a shortcuts sheet (⌘/) lists every key.
- **Keyboard**: ⌘1–4 views, ⌘S save, ⌘R refresh, Esc close, ⌘/ help. Focus ring: 2px accent,
  2px offset, `:focus-visible` only.
- **Light/dark**: both are first-class; theme follows the system by default, overridable in
  Settings (跟随系统 / 浅色 / 深色), applied before first paint (no flash).
- **Widths**: 375 / 768 / 980 / 1440 must all be correct. No horizontal scroll, no clipped mono
  text (truncate with ellipsis + title attribute), no overflow from long upstream URLs.
