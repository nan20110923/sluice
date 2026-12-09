# Changelog

All notable changes to Sluice are documented here. The release workflow copies
the section for the pushed tag into the GitHub Release body, and that same text
is what the in-app update card shows — so keep entries user-facing.

## Unreleased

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
