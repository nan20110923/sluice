# Changelog

All notable changes to Sluice are documented here. The release workflow copies
the section for the pushed tag into the GitHub Release body, and that same text
is what the in-app update card shows — so keep entries user-facing.

## 0.3.1

Everything here is about the same complaint: on a machine that had never been
configured, Sluice said the client's models had changed when nothing had, and
the client never actually got set up.

- **A machine that never synced now configures itself.** The client watcher only
  reacted to file changes, but a `models.json` that does not exist produces no
  events — so a fresh install, or a PC whose client never had a custom model,
  stayed unconfigured until someone pressed sync. It now checks on start and
  again on an idle timer, creating the file when models are selected.
- **The overview no longer warns about models you never selected.** On a machine
  that had never synced — including a fresh Windows install — the banner claimed
  the client's managed entries had changed and were "missing", while pressing
  sync did nothing and the warning stayed. An absent `models.json` is now read as
  an empty document: nothing selected means nothing to repair, and a selection
  means the next sync creates the file.
- **Unselecting a model is described as what it is.** Extra managed entries used
  to be reported as "missing"; the banner now says the entries are surplus.
  Every warning the overview shows is now something pressing sync actually
  clears — the one test that was missing from the drift detector.
- **A broken `models.json` finally gets its warning.** The "cannot parse, not
  writing" message never appeared, because the parse failure was thrown as a
  command error and the banner was cleared as if nothing was wrong. It is now
  reported, which matters: it is the message that explains why Sluice refuses
  to touch the file.
- **Sync refuses to delete models it cannot resolve.** Selected models are
  resolved through a local metadata cache; if that cache was empty (a fresh
  install that never pulled the model list), a sync saw "nothing selected" and
  removed the entries anyway. It now stops and asks for a model refresh instead —
  and the automatic repair uses the same check, so it cannot delete them either.

## 0.3.0

Sluice now builds and runs on Windows, from the same tag and the same release feed as
the macOS build. The proxy itself was already portable; what kept it macOS-only was the
shell around it — paths, autostart, tray artwork and the update flow.

- **Windows desktop app.** NSIS installer, per-user install, no administrator prompt
  and none on later updates. Windows 10 1809+ and Windows 11, x64.
- **Paths follow the platform.** App data lives in `%LOCALAPPDATA%\Sluice` on Windows
  (deliberately not the roamed `%APPDATA%`, since `config.json` holds keys in plaintext),
  and the client's `models.json` is found at `%USERPROFILE%\.workbuddy\models.json` —
  WorkBuddy resolves that the same way on both platforms, so there is no Windows-specific
  branch to drift.
- **Autostart, honestly.** Windows gets a per-user `Run` entry: it starts at login and
  does **not** come back after a crash, which the switch now says. macOS keeps its
  LaunchAgent and its crash respawn.
- **Updates on Windows close the app to install.** The installer replaces the binary and
  reopens the new version; there is no "installed, waiting for restart" step, because the
  process is gone by then. The proxy stops before the handoff so in-flight streams drain.
- **Closing the window explains itself once.** On Windows the window hides to the tray;
  the first time, a toast says the proxy is still running.
- **Native title bar on Windows.** Snap Layouts, edge resizing and the system menu all
  behave, rather than a hand-drawn imitation of them.
- **Colour tray icon on Windows**, drawn at 16–256px. The macOS monochrome template is
  invisible on a dark taskbar, so each platform gets the artwork it needs.
- **A failed start opens a dialog.** Windows has no console, so a bad config used to look
  like nothing happening at all; it now names the error and the log path. Runtime logs
  also go to `logs/sluice.log` on both platforms.

Fixes that apply to both platforms:

- **"Follow the system" now reads the system proxy.** The setting claimed to use the OS
  proxy configuration but only ever read `HTTP(S)_PROXY`; it now uses real system
  settings. TLS also trusts the OS certificate store, so corporate interception works.
- **`localhost` and loopback upstreams still bypass the proxy**, so a shell with
  `HTTP_PROXY` set cannot route local test traffic through a remote proxy.
- **The fake "custom" network mode is gone from the UI.** It was selectable, did nothing,
  and told you it was acting as "direct" when it was not. A config that already selected
  it still loads, and reads as "follow the system".
- **Log export no longer writes into a literal `~` folder.** The path is asked from the
  backend instead of being hardcoded.
- **Changing the client path takes effect immediately.** The drift watcher re-binds to
  the new file instead of watching the old one until restart.
- **`~` in the client path field is expanded**, as the placeholder always promised, and a
  relative path is refused rather than written into the working directory.

Colour now carries meaning consistently: the same red means the same thing wherever it
appears, and states that used to be plain grey text say themselves in a second channel.

- **`停止` is red.** The hero's one button was always accent teal, so "start" and "stop"
  looked identical. While the proxy runs it is a filled red button; while stopped it is
  the teal `启动`. Same geometry, so the pair reads as one switch.
- **Armed destructive actions are solid red.** `确认删除` and `确认重新生成` used a 14%
  red tint that was easy to miss — and a `:hover` rule outranked it, so the red faded
  under the cursor that had just armed it. Both are now filled, with dark text in dark
  mode and white text in light mode.
- **Log status codes are coloured at all.** `.log-table td`'s own colour silently beat
  the status classes, so every status code had been grey. 2xx is green, 4xx amber, 5xx
  red, and 3xx is neutral rather than counting as success.
- **The update row has a tone dot.** Failed, available and up-to-date stages were told
  apart by wording only; each now also carries a red/amber/green dot. The words still
  say it — colour is never the only channel.
- **The token-regeneration caution is amber, not teal.** It warns about a consequence,
  so it should not borrow the accent that means "this is the action".
- **Light-mode semantic text clears 4.5:1 on its own chip tints.** `warn` moved from
  `#9A5B00` to `#8A5200`; chips were where the old value quietly fell short.

The window is now a small, quiet utility instead of a dense dashboard: one job per
screen, a new mark, and everything you configure once tucked behind a single `高级`
disclosure. Settings went from roughly twenty always-visible rows to eight, plus one
collapsed group.

- **New mark** — a gate with one stream splitting into two, replacing the old
  fence-in-a-box. The menu bar gets a proper monochrome template icon, so it adapts to
  light and dark menu bars instead of showing an unreadable colour tile.
- **Overview** answers one question: is it running, and where. One hero card, one facts
  card, recent requests. The duplicated power button in the sidebar is gone — there is
  exactly one place to start or stop the proxy.
- **Settings** keeps appearance, launch, port, client sync and updates visible; session
  strategy, headers, network mode, User-Agent, token and storage paths moved behind
  `高级`.
- **Upstreams** became an accordion: the active upstream opens in place, models collapse
  into a single row until you need them, and a new upstream is created as a draft row
  inside the list rather than a separate editor panel.
- **Light and dark** were retuned together, and every text colour is now verified at
  4.5:1 or better against the surface it sits on.
- **The whole page header is the title bar.** Each page's header is a 72px, sticky,
  full-width drag region, so grabbing anywhere along the top — including the title
  text and the empty space around it — moves the window. It used to be a 14px strip
  that was nearly impossible to hit, and before that only the 204px sidebar dragged.
  Double-clicking it zooms, like a native title bar.
  (`data-tauri-drag-region` needs explicit `core:window:allow-start-dragging` and
  `core:window:allow-internal-toggle-maximize` capabilities; `core:default` grants
  neither, so the attribute silently did nothing.)
- **Cards no longer touch.** The "first group" spacing rule matched the first `<section>`
  rather than the first block, so the hero and the upstream card ended up flush.

## 0.2.0

Sluice can now update itself. There is nothing to configure: a few seconds
after launch it quietly asks GitHub Releases whether a newer build exists, and
Settings gains an About & Updates card with the running version, a manual
check, and a download/install/restart flow.

- **In-app updates** — check, download, install, and restart without leaving
  the app. Updates are verified with a minisign signature before installation;
  a failed download leaves the current version untouched.
- **Automatic failure stays quiet** — the startup check only logs. Manual
  checks always report a result, including the error and a link to the release
  page.
- **Update card in Settings** — shows the running version, release notes for
  the available build, real download progress, and a single explicit restart
  step. The check can be turned off.
- **Single version source** — the workspace `Cargo.toml` is now the only place
  the app version is written; `tauri.conf.json` inherits it.
- **Release pipeline** — pushing a `v*` tag builds an arm64 `.app`, `.dmg` and
  the signed updater archive on GitHub Actions, publishes them as a release,
  and writes `latest.json` for the updater.

### Upgrade note

0.1.0 has no updater and cannot update itself. Install 0.2.0 manually from the
release page — from then on, later versions arrive in-app.

## 0.1.0

First working release.

- Streaming request-rewriting gateway over axum, forwarding every path under the
  upstream base unchanged.
- Session derivation (content hash / fixed / passthrough) with per-profile
  overrides of client headers.
- Local token authentication, real key substitution only inside Sluice, and
  Host validation.
- Multiple upstream profiles with instant switching.
- `/v1/models` discovery, capability mapping, and per-model selection.
- `models.json` merge that touches only Sluice-owned entries, with drift
  auto-repair under a write-back budget.
- Menu-bar presence, close-to-hide, single instance, and LaunchAgent
  login start with crash respawn.
- Metadata-only logging with a ring buffer, file rotation, and JSONL export.
- Native-feeling control panel with light/dark themes, reduced motion, and
  responsive layouts.
