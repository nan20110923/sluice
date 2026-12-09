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

**Managed entry**:
A `models.json` row Sluice owns and may rewrite. Ownership is decided by
`vendor: Sluice` plus a loopback URL; every other row is untouchable.
_Avoid_: Injected model, synced model

**Update archive**:
The signed `.app.tar.gz` the updater downloads and installs in place. It is a
distribution artifact, not a user-facing download.
_Avoid_: Installer, package, DMG

**Release feed**:
The `latest.json` published with each GitHub Release. It names the available
version, the notes, and the update archive for the running platform.
_Avoid_: Update server, endpoint

**Signing key**:
The minisign keypair that signs update archives. The private half never leaves
the release workflow, and losing it ends the update path for installed users.
_Avoid_: Certificate, Apple identity
