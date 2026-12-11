# Windows ships as a first-class desktop app on the same tag, without Authenticode

Sluice v0.3 adds a Windows build. The decisions below are the ones a future
reader would otherwise try to "fix" back to the obvious macOS-shaped answer.

**One tag, two jobs, both must pass.** A `v*` tag builds macOS and Windows in
parallel off the same `Cargo.toml` version and publishes both into one
`latest.json`; the release happens only if both succeed. The rejected
alternative was letting a failed Windows job not block a macOS release. That is
worse than it looks: `tauri-plugin-updater` reports a missing platform key as
"already up to date", so a feed without `windows-*` fails silently for every
Windows user instead of erroring. Blocking is the only loud failure mode.

**No Authenticode certificate.** Windows shows SmartScreen's "protected your
PC" screen on first run, exactly as macOS shows Gatekeeper's on an unsigned
bundle. This is accepted for the same reason ADR 0001 rejected an Apple
Developer ID: the minisign signature on the update archive, not the OS code
signing, is what prevents a forged update from installing. An OV certificate
would not remove the warning until enough installs accumulate reputation; an EV
certificate would, at a price that does not fit a self-used app. The trust story
is therefore identical on both platforms, and adding a certificate later
supersedes this rather than reversing it.

**Unknown enum values must not fail the load.** Config enums keep variants that
the UI no longer offers (`NetworkMode::Custom`) instead of adding a
`#[serde(other)]` catch-all. A catch-all would silently swallow every future
typo and every future legitimate value, turning "your config is wrong" into
"your config quietly means something else". The cost is one dead variant; the
benefit is that a config file can never be silently reinterpreted.

**Windows keeps the system title bar.** The macOS build draws its own 72px drag
strip under an overlay title bar. Windows does not: Snap Layouts, edge resize,
multi-monitor DPI and the system menu are deep OS behaviour, and a hand-drawn
chrome that merely imitates them is a large amount of work for a worse result.
The Windows window therefore has native decorations and no in-app drag region.
This is reversible by editing `tauri.windows.conf.json` alone.

**Startup failures must be visible.** On Windows the binary runs under
`windows_subsystem = "windows"`, so there is no console and `eprintln!` goes
nowhere. A fatal startup error — unreadable config, unwritable data directory —
raises a native message box naming the error and the log path instead of
exiting silently. Falling back to a default config was rejected: it would
overwrite the user's token and profiles, converting a read failure into data
loss.
