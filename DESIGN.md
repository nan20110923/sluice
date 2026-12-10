# Sluice — Design Specification

> A local request-rewriting gateway that sits between a client and an upstream API.
> The window is a **small, quiet macOS utility**: it opens for seconds, answers one
> question ("is it working, and what is it doing?"), and gets out of the way.

---

## 1. Governing idea: complexity stays in the system

The product rule comes first, and every layout decision below follows from it:

- **The default screen shows only what changes day to day.** Everything you configure
  once and forget — session strategy, headers, tokens, paths — lives behind one
  disclosure labelled `高级`.
- **One job per screen.** Overview answers "is it running". 上游 answers "which upstream,
  which models". 日志 answers "what happened". 设置 answers "how should the app behave".
- **A row is a sentence.** Title (the fact), optional one-line description (the
  consequence), one control on the right. No nested cards, no badge on every row.
- **Nothing important is one press away from being lost.** Destructive actions arm in
  place, state their consequence next to themselves, and retract after 4 s or on Esc.

Target density: 设置 has **eight visible rows** across three cards plus one `高级` row.
If a new setting must be visible, something else moves behind `高级`.

---

## 2. Materiality

**Metaphor: a machined instrument, not a dashboard.**

Surfaces are **anodized graphite** (dark) or **clean paper** (light). Structure is drawn
with **hairlines** (`--line`, 6–7% alpha) or, where a boundary must read as a real edge,
a single **1px ring** (`box-shadow: 0 0 0 1px`). No drop shadows on resting content;
shadows are only for genuinely floating material (toasts, the shortcuts sheet).

Nothing floats gratuitously. No gradient hero, no decorative illustration, no icon tile
per section. One mark (the gate), one accent.

Three bands, left to right:

1. **Rail** — identity, navigation, and a read-only live status line at the bottom.
2. **Stage** — a centred column (`--page: 720px`), one job per screen.
3. **Toasts** — bottom-right, transient, never blocking.

Data is monospaced where it is a *reading* (addresses, ports, paths, byte counts,
latency, status codes); prose is set in the system UI face.

---

## 3. Color

Single accent. Accent means **"this is live / this is the action"** and nothing else.

| Token | Dark | Light | Role |
|---|---|---|---|
| `bg` | `#0C0E11` | `#F3F4F6` | window canvas |
| `surface` | `#16191D` | `#FFFFFF` | cards |
| `surface-2` | `#1E2228` | `#EFF1F4` | fields, hover, segmented track |
| `surface-3` | `#272C33` | `#E4E8EC` | pressed, chips, progress track |
| `surface-4` | `#31373F` | `#D7DCE1` | switch-off track, seg thumb (dark) |
| `line` | `rgba(255,255,255,.06)` | `rgba(12,16,20,.07)` | hairline separators |
| `line-2` | `rgba(255,255,255,.13)` | `rgba(12,16,20,.15)` | field ring, checkbox ring |
| `text` | `#ECEEF1` | `#101418` | primary |
| `text-2` | `#9BA3AD` | `#5A636E` | secondary |
| `text-3` | `#828C99` | `#666F7A` | tertiary / descriptions |
| `accent` | `#4FD1C5` | `#0E7C74` | live state, primary action |
| `accent-ink` | `#05201D` | `#FFFFFF` | text on accent |
| `err-ink` | `#2A0A0A` | `#FFFFFF` | text on an `err` fill |
| `ok` / `warn` / `err` | `#4ADE80` / `#F5B94A` / `#F87171` | `#15803D` / `#8A5200` / `#B42318` | semantic only |

Semantic fills are `color-mix(in oklab, var(--tone) 10–14%, var(--surface))` with a
matching hairline — never a saturated block. Status is **a dot plus a word**, never
colour alone.

**Red has exactly two jobs**, and they are different things:

- **`err` as a fill** — a button that ends something (`停止`) or a destructive
  confirmation (`确认删除`, `确认重新生成`). Filled, with `err-ink` text, so it
  cannot be mistaken for a resting control. This is *not* an error state.
- **`err` as a tone** — something actually failed (a 5xx row, a failed update check,
  an unparseable client file). Text, dot or banner tint, never a solid block.

The same two rules apply to `warn` (a decision needs you: update available, 4xx,
drift) and `ok` (it worked: 2xx, up to date). A 3xx is neither — it stays neutral
`text-2`.


**Contrast is a hard requirement, not a target.** Every text token is verified ≥ 4.5:1
against both `surface` and `bg`:

| Pair | Dark | Light |
|---|---|---|
| `text` on surface | 15.2 | 18.5 |
| `text-2` on surface | 6.9 | 6.1 |
| `text-3` on surface | 5.2 | 5.1 |
| `text-3` on bg | 5.7 | 4.6 |
| `accent` on surface | 9.5 | 5.1 |
| `accent-ink` on accent | 9.2 | 5.1 |

Re-run these ratios whenever a neutral changes; tertiary text is where contrast
silently degrades.

---

## 4. Typography

- **UI / prose:** `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "PingFang SC", sans-serif`
- **Readings / paths:** `ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace`
- Base 13px / 1.5. Nothing a user must read goes below 11px.
- Tabular numerals everywhere a number can change.

| Role | Size / weight / tracking |
|---|---|
| Page title | 22 / 600 / -.015em |
| Row title | 13 / 400 (600 when it is the whole row's meaning) |
| Row description | 11.5 / 400, `text-3` |
| Group label | 12 / 500, `text-2` |
| Hero readout | clamp(21–28) / 600 / -.025em, mono |
| Reading (mono) | 12 / 400, `text-2` |
| Footnote | 11–11.5 / 400, `text-3` |

Maximum three type sizes per card. No letter-spacing on Chinese text.

---

## 5. Layout & geometry

- Design canvas 900×620 (the real default window); min 560×480.
- **4px base grid**; spacing 2 / 4 / 6 / 8 / 12 / 14 / 16 / 24 / 34.
- Rail 204px. Under 820px it collapses to a 58px icon rail; under 640px it becomes a
  bottom tab bar and the stage takes the full width.
- Stage column: max-width 720px, centred, gutter 26px (20 compact, 14 narrow).
- Cards: radius 14px, rows 48px min-height with 11px vertical padding, one hairline
  between rows and none after the last.
- One focal element per screen (Overview's hero; 上游's open upstream; the log table).
- 560 / 760 / 900 / 1440 must all be correct: no horizontal scroll, no clipped mono
  text (truncate with ellipsis + `title`), no overflow from long URLs.

### Motion language (binding)

All motion is a *state transition with an explanation*. One set of curves, one set of
durations.

| Token | Value |
|---|---|
| `--dur-1` | 90ms — press, hover |
| `--dur-2` | 160ms — control state, icon swap |
| `--dur-3` | 220ms — reveal/collapse, view switch |
| `--dur-4` | 340ms — emphasis, count-up |
| `--ease-out` | `cubic-bezier(.22,1,.36,1)` |
| `--ease-in-out` | `cubic-bezier(.4,0,.2,1)` |
| `--ease-exit` | `cubic-bezier(.4,0,1,1)` |
| `--ease-spring` | `cubic-bezier(.34,1.4,.64,1)` — knob, check only |

Rules:

1. **Answer on press.** Pressables compress to `scale(.97)` in 90ms and spring back.
2. **Appear with origin.** New material (inline editor, conditional field, toast)
   expands from where it came (`grid-template-rows 0fr→1fr` + opacity), never fades in
   from nowhere.
3. **Leave faster than arrive** (`--ease-exit`, 160ms) and collapse the space it held.
4. **Numbers tween**, tabular-nums, no re-layout; integers step, never decimals.
5. **Loading is a line, not a spinner field.** A 2px line in the row; first load may
   skeleton once, refreshes never flash empty.
6. **Success draws a check** (stroke-dashoffset 220ms); failure shakes the field ±2px.
7. **Hover tint only** — no translate on rows; row actions fade in.
8. **Live data never re-animates old rows.** New log rows enter at the top with a 160ms
   opacity slide and a one-shot tint; existing rows are reconciled in place.
9. **Everything interruptible**: transitions (not keyframes) for reversible states;
   re-pressing mid-flight retargets from the current computed value.
10. **Reduced motion**: `prefers-reduced-motion: reduce`, or the in-app override, turns
    transforms and tweens off (opacity capped at 120ms), no auto-scroll, no count-up.
    Layout must be identical.

---

## 6. Components

- **Hero (Overview).** One card: live state (dot + word), address in mono, one sentence
  of consequence, one button. While stopped it is `启动` in accent; while running it
  is `停止` filled `err` — same geometry, opposite meaning, so the pair reads as one
  switch. The rail footer mirrors the same state read-only; there is exactly **one**
  place to start or stop the proxy.
- **Rows.** `row-title` + optional `row-desc` + `row-control`. Controls are switches,
  segmented controls, or plain text buttons; nothing is boxed unless it is a field.
- **Fields.** Filled wells (`surface-2` + 1px `line` ring) that gain an accent ring on
  focus. No outlines at rest.
- **Segmented control.** Track `surface-2`, thumb `surface-4` (white in light), thumb
  slides with `--dur-3`. `setSegment()` moves it; it is never rebuilt on change.
- **Switch.** 36×21, accent when on, knob widens on press. Optimistic flip with visible
  rollback if the backend rejects.
- **Disclosure (`高级`, `模型列表`, `会话与请求头`).** A quiet row with a chevron that
  rotates 90°. Collapsed by default unless the stored config actually needs it (a
  profile with a custom strategy or extra headers opens 会话与请求头 on first paint).
- **Banner.** One line, one action, semantic tint. Only appears when something is wrong
  or needs a decision.
- **Empty state.** Icon, one sentence, and the next action in bold.
- **Toast.** Bottom-right, at most three, with a 1.5px progress hairline; errors stay 7 s.

---

## 7. Interaction laws

- **Press has an answer; press again takes it back.** Toggles flip optimistically.
- **Nothing that loses data is one press.** Delete and token regeneration arm in place,
  explain the consequence, auto-disarm after 4 s; Esc cancels. The armed control is a
  **solid `err` fill** with the consequence spelled out next to it — a tinted outline
  was too easy to miss and, because `:hover` outranked it, lost its colour under the
  cursor that had just armed it.
- **Don't interrupt hands.** Preferences save on change (no Save button) with an inline
  `已保存` acknowledgment. The upstream editor is the one place with an explicit
  `保存`, because it is a multi-field object; Esc closes it and ⌘S saves.
- **Self-explaining.** Every icon has a tooltip; dangerous controls state their effect;
  empty states say what to do next; ⌘/ lists every key.
- **Keyboard**: ⌘1–4 views, ⌘S save, ⌘R refresh, ⌘K / `/` focus filter, Esc close or
  disarm, ⌘/ help. Focus ring: 2px accent, 2px offset, `:focus-visible` only.
- **Light/dark** are both first-class; theme follows the system by default (跟随系统 /
  浅色 / 深色), applied before first paint so there is never a flash.

---

## 8. The mark

The icon is a **gate with one stream splitting into two**: a rounded bar (the sluice
gate) above a stem that forks into two strokes. It says what the app does — one client
request, rewritten and routed — and it still reads at 16px.

- App icon: 1024px rounded tile, graphite gradient, mint gradient mark, 1px light rim.
- Menu bar: a **monochrome template** (`src-tauri/icons/trayTemplate@2x.png`) so macOS
  tints it for light/dark menu bars and for reduced transparency.
- In-app: the same geometry as an inline SVG in the rail, single accent colour.

Never place the full-colour tile in the menu bar; at 18pt the gradient disappears and
the mark turns to mud.
