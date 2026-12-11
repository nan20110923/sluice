# Sluice

A local request-rewriting gateway that sits between a client and an upstream
API. It exists because some upstreams demand headers the client cannot be
configured to send.

## Language

**Upstream**:
The real API Sluice forwards to, identified by a base URL, a key, and header
rules.
_Avoid_: Provider, backend, target

**Profile**:
One complete upstream configuration: base URL, key, headers, session strategy,
and model selection. Switching profiles changes where traffic goes.
_Avoid_: Account, connection, config

**Session**:
The value Sluice derives and injects into the session header. It is either a
content hash, a fixed value, or the client's own value passed through.
_Avoid_: Conversation, thread

**Client path**:
Where the client's `models.json` lives. It is either auto-detected per platform
from the user's home directory or set by the user; Sluice never guesses a path
from another OS.
_Avoid_: Config location, sync target

**Managed entry**:
A `models.json` row Sluice owns and may rewrite. Ownership is decided by
`vendor: Sluice` plus a loopback URL; every other row is untouchable.
_Avoid_: Injected model, synced model

**Entry name**:
The `name` field of a managed entry. It carries the vendor (`Sluice`), not the
upstream's display name: the client labels a custom model `name:id` when the two
differ and shows `name` alone in its Settings list, so the vendor name keeps
both places short and identifiable. The `id` holds model identity and is what
the proxy forwards upstream.
_Avoid_: Model title, display name (those are upstream facts, not this field)

**Update archive**:
The signed installer the updater fetches for the running platform: a
`.app.tar.gz` on macOS, an NSIS `.exe` on Windows. It is a distribution
artifact, not the user-facing download.
_Avoid_: Installer, package, DMG

**Release feed**:
The `latest.json` published with each GitHub Release. It names the available
version and the notes, and files one update archive per platform key, so a
single feed serves every OS.
_Avoid_: Update server, endpoint

**Platform key**:
The `{os}-{arch}` name a release feed files an update archive under, such as
`darwin-aarch64` or `windows-x86_64`. A client reads only its own key, and a
missing key is reported as "already up to date" rather than as an error, so
every release must publish every platform.
_Avoid_: Target, triple, channel

**Autostart**:
The switch that starts Sluice hidden at login. What it guarantees differs by
platform: macOS also respawns it after a crash, while Windows launches it once
and leaves it down if it dies.
_Avoid_: Login item, startup entry, daemon

**Data directory**:
The single private folder Sluice owns for its own state — config, logs,
backups. It lives under each platform's per-user local location and is never a
roamed or synced folder, because the config holds upstream keys in plaintext.
_Avoid_: AppData, install directory, support folder

**Signing key**:
The minisign keypair that signs update archives. The private half never leaves
the release workflow, and losing it ends the update path for installed users.
_Avoid_: Certificate, Apple identity
