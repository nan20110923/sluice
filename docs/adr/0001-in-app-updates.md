# In-app updates ship via GitHub Releases with a minisign signature, not Apple code signing

Sluice v0.2 updates itself by downloading a `.app.tar.gz` from the latest GitHub
Release, verifying a minisign signature embedded in `latest.json`, and swapping
the bundle in place. The app is ad-hoc signed, not notarized.

The obvious alternative — buy an Apple Developer ID, notarize, and rely on
Gatekeeper — was rejected because it costs an annual fee and a release
ceremony for an app that is self-used and distributed to a handful of people,
while the updater's own signature already prevents a forged update from
installing. Tauri's macOS installer path never consults Apple code signing: it
extracts the archive and exchanges the bundle with `renamex_np`, elevating
through an admin prompt only if the install location is not writable.

Consequences worth remembering:

- The minisign private key is now the only thing standing between a compromised
  feed and code execution on every installed copy. It is password-protected and
  stored in GitHub Secrets; losing it means every installed user must install
  manually one more time.
- A manually downloaded release still carries the quarantine attribute, so the
  first install needs the usual right-click → Open. Updates downloaded by the
  updater do not, so this only affects first contact.
- If Apple signing is added later, this decision is superseded rather than
  reversed: the update path stays the same, only the trust story improves.
