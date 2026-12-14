//! `models.json` integration.
//!
//! Ownership rule (design Q17): a managed entry is one whose `vendor` is exactly
//! `Sluice` **and** whose `url` host is loopback. Nothing else is touched —
//! entries written by other tools, previous proxies, or the user are preserved
//! verbatim, and are neither detected nor cleaned up (design Q27).
//!
//! Client facts verified against the WorkBuddy bundle:
//!
//! * Save paths re-read the file and upsert a single entry, so managed entries
//!   survive normal client edits.
//! * The client may *encrypt* `apiKey` when its credential policy is
//!   `files`/`fields`; in that case we leave the field alone.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::store::{self, StoreError};

/// `vendor` value Sluice stamps on its own entries.
pub const MANAGED_VENDOR: &str = "Sluice";

/// What a managed entry should look like.
#[derive(Debug, Clone)]
pub struct ManagedModel {
    pub id: String,
    pub name: String,
    pub url: String,
    pub token: String,
    pub max_input_tokens: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub supports_tool_call: bool,
    pub supports_images: bool,
    pub supports_reasoning: bool,
    pub reasoning_efforts: Vec<String>,
}

impl ManagedModel {
    fn to_json(&self) -> Value {
        let mut obj = json!({
            "id": self.id,
            "name": self.name,
            "vendor": MANAGED_VENDOR,
            "url": self.url,
            "apiKey": self.token,
            "supportsToolCall": self.supports_tool_call,
            "supportsImages": self.supports_images,
            "supportsReasoning": self.supports_reasoning,
            "useCustomProtocol": false,
            "temperature": 1,
            "disabled": false,
            "tags": ["custom"],
        });

        if let Some(v) = self.max_input_tokens {
            obj["maxInputTokens"] = json!(v);
        }
        if let Some(v) = self.max_output_tokens {
            obj["maxOutputTokens"] = json!(v);
        }
        if self.supports_reasoning && !self.reasoning_efforts.is_empty() {
            obj["reasoning"] = json!({
                "defaultEffort": self.reasoning_efforts[0],
                "supportedEfforts": self.reasoning_efforts,
            });
        }
        obj
    }
}

/// Outcome of a sync, for logging and the UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncReport {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
    pub preserved: usize,
    /// True when the file already matched the desired state.
    pub unchanged: bool,
    /// Ids that exist more than once after the write, with the vendors
    /// involved. Sluice never resolves these: a duplicate usually means a
    /// leftover entry from another tool, and removing it is the user's call.
    pub duplicate_ids: Vec<(String, Vec<String>)>,
}

/// Find ids declared by more than one entry.
pub fn duplicate_ids(models: &[Value]) -> Vec<(String, Vec<String>)> {
    let mut seen: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    for entry in models {
        let Some(id) = entry.get("id").and_then(Value::as_str) else {
            continue;
        };
        let vendor = entry
            .get("vendor")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        seen.entry(id.to_string()).or_default().push(vendor);
    }
    seen.into_iter().filter(|(_, vendors)| vendors.len() > 1).collect()
}

/// True when `entry` is owned by Sluice.
pub fn is_managed(entry: &Value) -> bool {
    let vendor_ok = entry.get("vendor").and_then(Value::as_str) == Some(MANAGED_VENDOR);
    if !vendor_ok {
        return false;
    }
    entry
        .get("url")
        .and_then(Value::as_str)
        .map(is_loopback_url)
        .unwrap_or(false)
}

fn is_loopback_url(url: &str) -> bool {
    let Some(rest) = url.split("://").nth(1) else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if authority.starts_with('[') {
        // IPv6 literal: keep bracketed content.
        authority
            .split(']')
            .next()
            .map(|s| format!("{s}]"))
            .unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or("").to_string()
    };
    host == "localhost" || host == "127.0.0.1" || host == "[::1]"
}

/// True when the client has replaced `apiKey` with its own encoded wrapper.
fn api_key_is_encoded(entry: &Value) -> bool {
    match entry.get("apiKey") {
        Some(Value::String(_)) => false,
        Some(Value::Object(_)) | Some(Value::Array(_)) => true,
        _ => false,
    }
}

/// Load the document as a top-level array, tolerating a `{ "models": [...] }`
/// wrapper (the client accepts both).
fn as_model_array(mut doc: Value) -> Option<Vec<Value>> {
    if let Some(arr) = doc.as_array() {
        return Some(arr.clone());
    }
    if let Some(arr) = doc.get_mut("models").and_then(Value::as_array_mut) {
        return Some(std::mem::take(arr));
    }
    None
}

fn wrap_like(original: &Value, models: Vec<Value>) -> Value {
    match original {
        Value::Array(_) | Value::Null => Value::Array(models),
        other => {
            // Preserve sibling keys of a `{ "models": [...] }` document.
            let mut obj = other.clone();
            obj["models"] = Value::Array(models);
            obj
        }
    }
}

/// Merge `desired` into the document at `path`.
///
/// Returns an error only when the existing file cannot be parsed — in that case
/// nothing is written, because overwriting would destroy the user's models.
pub fn sync(path: &Path, desired: &[ManagedModel]) -> Result<SyncReport, StoreError> {
    let original: Value = match store::read_json::<Value>(path)? {
        Some(v) => v,
        None => Value::Array(Vec::new()),
    };

    let Some(existing) = as_model_array(original.clone()) else {
        return Err(StoreError::Parse {
            path: path.to_path_buf(),
            source: serde_json::from_str::<Value>("null").unwrap_err(),
        });
    };

    let mut out: Vec<Value> = Vec::with_capacity(existing.len() + desired.len());
    let mut preserved = 0usize;
    let mut removed = 0usize;

    let wanted_ids: Vec<&str> = desired.iter().map(|m| m.id.as_str()).collect();

    for entry in &existing {
        if is_managed(entry) {
            let id = entry.get("id").and_then(Value::as_str).unwrap_or_default();
            if !wanted_ids.contains(&id) {
                removed += 1;
                continue; // stale managed entry
            }
            // Managed entries are regenerated below; drop the old copy.
            continue;
        }
        preserved += 1;
        out.push(entry.clone());
    }

    let mut added = 0usize;
    let mut updated = 0usize;

    for model in desired {
        let mut fresh = model.to_json();

        // Preserve a client-encoded apiKey rather than fighting the client's
        // credential layer (design §6.6).
        if let Some(previous) = existing
            .iter()
            .find(|e| is_managed(e) && e.get("id").and_then(Value::as_str) == Some(&model.id))
        {
            if api_key_is_encoded(previous) {
                if let Some(encoded) = previous.get("apiKey") {
                    fresh["apiKey"] = encoded.clone();
                }
            }
            if previous == &fresh {
                updated += 0;
            } else {
                updated += 1;
            }
        } else {
            added += 1;
        }

        out.push(fresh);
    }

    let next = wrap_like(&original, out);

    let unchanged = original == next;
    if !unchanged {
        store::write_json(path, &next)?;
    }

    let final_models = as_model_array(next.clone()).unwrap_or_default();

    Ok(SyncReport {
        added,
        updated,
        removed,
        preserved,
        unchanged,
        duplicate_ids: duplicate_ids(&final_models),
    })
}

/// Detect managed entries that differ from `desired` in a way a sync would fix.
///
/// Used by the watcher to decide whether a heal pass is needed, and by the
/// overview banner to explain what is off. Only differences `sync` would
/// actually change are reported, because a banner the user cannot clear by
/// pressing sync is worse than no banner at all.
pub fn drift(path: &Path, desired: &[ManagedModel]) -> Result<Vec<DriftKind>, StoreError> {
    let existing = match store::read_json::<Value>(path) {
        Ok(Some(doc)) => match as_model_array(doc) {
            Some(arr) => arr,
            None => return Ok(vec![DriftKind::Unparseable]),
        },
        // A file that does not exist yet is an empty document. Comparison then
        // decides: with nothing selected that means "no drift", and with
        // selections it means "missing" → the next sync creates the file.
        Ok(None) => Vec::new(),
        // A broken file has to reach the banner as "unparseable": that is the
        // guard that stops us overwriting the user's models, so staying quiet
        // about it would hide the one message that matters. A real read error
        // (permissions, a directory in the way) stays an error.
        Err(StoreError::Parse { .. }) => return Ok(vec![DriftKind::Unparseable]),
        Err(e) => return Err(e),
    };

    let managed: Vec<&Value> = existing.iter().filter(|e| is_managed(e)).collect();

    let mut missing = false;
    let mut stale_url = false;
    let mut stale_fields = false;

    for model in desired {
        match managed
            .iter()
            .find(|e| e.get("id").and_then(Value::as_str) == Some(model.id.as_str()))
        {
            None => missing = true,
            Some(entry) => {
                if entry.get("url").and_then(Value::as_str) != Some(model.url.as_str()) {
                    stale_url = true;
                }
                if !fields_match(entry, model) {
                    stale_fields = true;
                }
            }
        }
    }

    // Managed entries nobody selected any more. Sync removes them, so they are
    // drift — but they are *extra*, not missing, and the banner must say so.
    let extra = managed.iter().any(|entry| {
        let id = entry.get("id").and_then(Value::as_str).unwrap_or_default();
        !desired.iter().any(|m| m.id == id)
    });

    // Fixed order: the banner reads labels in this sequence, and a kind must
    // appear once no matter how many entries are affected.
    let mut kinds = Vec::new();
    if !duplicate_ids(&existing).is_empty() {
        kinds.push(DriftKind::Duplicates);
    }
    if missing {
        kinds.push(DriftKind::Missing);
    }
    if extra {
        kinds.push(DriftKind::Extra);
    }
    if stale_url {
        kinds.push(DriftKind::StaleUrl);
    }
    if stale_fields {
        kinds.push(DriftKind::StaleFields);
    }
    Ok(kinds)
}

/// Fields Sluice treats as its own contract with the client.
///
/// Deliberately excludes `disabled`, `name` and `tags`: the client exposes
/// those as user-facing knobs, and rewriting them to our defaults would flip a
/// switch the user just set on every heal pass. `apiKey` is excluded because
/// the client may encode it, and unknown extras are ignored because the client
/// is free to attach its own.
const OWNED_FIELDS: [&str; 5] = [
    "maxInputTokens",
    "maxOutputTokens",
    "supportsToolCall",
    "supportsImages",
    "supportsReasoning",
];

/// True when the fields Sluice owns on a managed entry still match `model`.
///
/// Compared against the same `to_json` a sync writes, so the two definitions
/// cannot drift apart. `url` is checked separately — it is the one field the
/// banner names.
fn fields_match(entry: &Value, model: &ManagedModel) -> bool {
    let fresh = model.to_json();
    let fields_ok = OWNED_FIELDS.iter().all(|key| entry.get(*key) == fresh.get(*key));
    // Only compare `reasoning` when we would write one; a stale leftover is
    // removed by the next sync without needing a banner of its own.
    let reasoning_ok = !model.supports_reasoning
        || model.reasoning_efforts.is_empty()
        || entry.get("reasoning") == fresh.get("reasoning");
    fields_ok && reasoning_ok
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriftKind {
    Missing,
    StaleUrl,
    StaleFields,
    /// A managed entry that is no longer selected; sync removes it.
    Extra,
    Unparseable,
    /// An id appears more than once; Sluice will not resolve this on its own.
    Duplicates,
}

/// Default client config location: `<home>/.workbuddy/models.json`, unless an
/// override variable points elsewhere.
///
/// WorkBuddy resolves this with `os.homedir()` joined to its product's
/// `dataFolderName`, with no per-platform branch, so the same rule holds on
/// Windows (`%USERPROFILE%\.workbuddy\models.json`) and macOS. `dirs::home_dir`
/// is what makes that true on our side too.
///
/// `None` when neither variable is set and the OS reports no home directory.
pub fn default_client_path() -> Option<PathBuf> {
    for key in ["WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR"] {
        if let Ok(dir) = std::env::var(key) {
            let dir = dir.trim();
            if !dir.is_empty() {
                return Some(Path::new(dir).join("models.json"));
            }
        }
    }
    dirs::home_dir().map(|home| home.join(".workbuddy").join("models.json"))
}

/// Turn whatever the user typed into a stored path, or `None` for auto-detect.
///
/// `~` and `~/…` are expanded against the home directory because the field's
/// placeholder promises it. Everything else is taken as typed, with one
/// exception: a path this platform reads as *relative* is refused, because it
/// would write into whatever directory the process happened to start in.
///
/// "Absolute" here cannot mean `Path::is_absolute()`: on Windows that is false
/// for `/Users/me/.workbuddy/models.json`, which is a perfectly valid target
/// carried over from a macOS install. A leading separator, a drive prefix, or a
/// UNC path all count, so a config moved between machines keeps working instead
/// of silently reverting to auto-detect.
pub fn normalize_client_path(input: &str) -> Option<PathBuf> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = match trimmed {
        "~" => dirs::home_dir(),
        _ => trimmed.strip_prefix("~/").map_or_else(
            || Some(PathBuf::from(trimmed)),
            |rest| dirs::home_dir().map(|home| home.join(rest)),
        ),
    };
    expanded.filter(|p| is_rooted(p))
}

/// True when `path` names a location from a root rather than the working
/// directory, on any platform this build might read a config from.
fn is_rooted(path: &Path) -> bool {
    if path.is_absolute() {
        return true;
    }
    // A POSIX-style absolute path is not "absolute" on Windows, and a UNC path
    // (`\\server\share`) is not "absolute" on macOS; both are still rooted, and
    // refusing them would discard a config carried between machines.
    let Some(text) = path.to_str() else {
        return false;
    };
    text.starts_with('/')
        || text.starts_with('\\')
        // A drive-qualified path. `C:\foo` already matched is_absolute on
        // Windows; this also keeps it on macOS. `C:foo` deliberately does not
        // match — that is drive-relative, i.e. the cwd hazard again.
        || (text.len() >= 3
            && text.as_bytes()[0].is_ascii_alphabetic()
            && text.as_bytes()[1] == b':'
            && matches!(text.as_bytes()[2], b'\\' | b'/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(id: &str) -> ManagedModel {
        ManagedModel {
            id: id.into(),
            name: format!("Model {id}"),
            url: "http://127.0.0.1:8800/v1/chat/completions".into(),
            token: "sk-sluice-test".into(),
            max_input_tokens: Some(1000),
            max_output_tokens: Some(500),
            supports_tool_call: true,
            supports_images: false,
            supports_reasoning: true,
            reasoning_efforts: vec!["low".into(), "high".into()],
        }
    }

    fn tempdir() -> PathBuf {
        let p = std::env::temp_dir().join(format!("sluice-sync-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn write(path: &Path, v: &Value) {
        store::write_json(path, v).unwrap();
    }

    #[test]
    fn creates_file_when_absent() {
        let dir = tempdir();
        let path = dir.join("models.json");
        let report = sync(&path, &[model("a")]).unwrap();
        assert_eq!(report.added, 1);
        let doc: Value = store::read_json(&path).unwrap().unwrap();
        assert_eq!(doc.as_array().unwrap().len(), 1);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preserves_foreign_entries_verbatim() {
        let dir = tempdir();
        let path = dir.join("models.json");
        let foreign = json!({
            "id": "theirs",
            "vendor": "Custom",
            "url": "https://other.example/v1",
            "apiKey": "sk-other",
            "unknownField": {"keep": true}
        });
        write(&path, &json!([foreign]));

        sync(&path, &[model("a")]).unwrap();

        let doc: Value = store::read_json(&path).unwrap().unwrap();
        let arr = doc.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0], foreign, "foreign entry must be byte-identical");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preserves_legacy_entries_pointing_at_loopback() {
        // Design Q27: entries from the old proxy are NOT touched.
        let dir = tempdir();
        let path = dir.join("models.json");
        let legacy = json!({
            "id": "legacy",
            "vendor": "OpenCode Go",
            "url": "http://127.0.0.1:8919/v1/chat/completions",
            "apiKey": "sk-real-key"
        });
        write(&path, &json!([legacy]));

        let report = sync(&path, &[model("a")]).unwrap();

        assert_eq!(report.removed, 0);
        let doc: Value = store::read_json(&path).unwrap().unwrap();
        assert_eq!(doc.as_array().unwrap()[0], legacy);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn removes_deselected_managed_entries_only() {
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a"), model("b")]).unwrap();
        let report = sync(&path, &[model("a")]).unwrap();
        assert_eq!(report.removed, 1);

        let doc: Value = store::read_json(&path).unwrap().unwrap();
        let ids: Vec<_> = doc
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids, vec!["a"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn second_identical_sync_is_a_noop() {
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a")]).unwrap();
        let report = sync(&path, &[model("a")]).unwrap();
        assert!(report.unchanged);
        assert_eq!(report.added, 0);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn unparseable_file_is_never_overwritten() {
        let dir = tempdir();
        let path = dir.join("models.json");
        std::fs::write(&path, "{ broken").unwrap();

        assert!(sync(&path, &[model("a")]).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn preserves_client_encoded_api_key() {
        let dir = tempdir();
        let path = dir.join("models.json");
        let encoded = json!({"__vault": "ciphertext"});
        let mut entry = model("a").to_json();
        entry["apiKey"] = encoded.clone();
        write(&path, &json!([entry]));

        sync(&path, &[model("a")]).unwrap();

        let doc: Value = store::read_json(&path).unwrap().unwrap();
        assert_eq!(doc.as_array().unwrap()[0]["apiKey"], encoded);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn handles_models_wrapper_object() {
        let dir = tempdir();
        let path = dir.join("models.json");
        write(&path, &json!({"models": [], "other": 1}));

        sync(&path, &[model("a")]).unwrap();

        let doc: Value = store::read_json(&path).unwrap().unwrap();
        assert!(doc.get("models").is_some());
        assert_eq!(doc["other"], 1);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn drift_detects_missing_and_stale() {
        let dir = tempdir();
        let path = dir.join("models.json");

        assert_eq!(drift(&path, &[model("a")]).unwrap(), vec![DriftKind::Missing]);

        sync(&path, &[model("a")]).unwrap();
        assert!(drift(&path, &[model("a")]).unwrap().is_empty());

        let mut changed = model("a");
        changed.url = "http://127.0.0.1:9999/v1/chat/completions".into();
        assert!(drift(&path, &[changed]).unwrap().contains(&DriftKind::StaleUrl));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn nothing_selected_and_no_file_is_not_drift() {
        // A machine that never selected a model — a fresh install, or a PC
        // whose client was never given a custom model — has no models.json at
        // all. Reporting `missing` there raises a banner that no sync can
        // clear, because the correct sync writes nothing.
        let dir = tempdir();
        let path = dir.join("models.json");
        assert!(drift(&path, &[]).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn nothing_selected_with_a_missing_file_stays_quiet_after_sync() {
        // The banner must be clearable: whatever drift reports, a sync has to
        // resolve it. This is the end-to-end version of the case above.
        let dir = tempdir();
        let path = dir.join("models.json");
        let kinds = drift(&path, &[]).unwrap();
        let report = sync(&path, &[]).unwrap();
        assert!(kinds.is_empty(), "banner would show with nothing to fix");
        assert!(report.unchanged);
        assert!(!path.exists(), "an empty selection must not create the file");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn foreign_entries_alone_are_not_drift() {
        // The client's own models are not ours to police: a user with five
        // custom models and nothing selected must not see a warning.
        let dir = tempdir();
        let path = dir.join("models.json");
        write(
            &path,
            &json!([
                {"id": "theirs", "vendor": "Custom", "url": "https://other.example/v1"},
                {"id": "legacy", "vendor": "OpenCode Go", "url": "http://127.0.0.1:8919/x"}
            ]),
        );
        assert!(drift(&path, &[]).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn unselecting_a_model_reports_extra_not_missing() {
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a"), model("b")]).unwrap();

        let kinds = drift(&path, &[model("a")]).unwrap();
        assert_eq!(kinds, vec![DriftKind::Extra], "b is still managed but not selected");

        // And the banner is clearable: the same sync removes it.
        sync(&path, &[model("a")]).unwrap();
        assert!(drift(&path, &[model("a")]).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn drift_reports_each_kind_once_however_many_entries_are_affected() {
        // Two entries go missing at once; the banner lists the kind, not a
        // count, so the enum must not repeat.
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a"), model("b")]).unwrap();
        write(&path, &json!([]));

        assert_eq!(drift(&path, &[model("a"), model("b")]).unwrap(), vec![DriftKind::Missing]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_missing_file_with_selections_is_missing_and_sync_creates_it() {
        // The other half of the "no file" case: a machine that *has* selections
        // but no file yet must get one. Reporting nothing here would leave the
        // client unconfigured forever.
        let dir = tempdir();
        let path = dir.join("models.json");

        assert_eq!(drift(&path, &[model("a")]).unwrap(), vec![DriftKind::Missing]);
        sync(&path, &[model("a")]).unwrap();
        assert!(path.exists(), "sync must create the file it reported as missing");
        assert!(drift(&path, &[model("a")]).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_corrupt_file_is_reported_as_unparseable_not_an_error() {
        // The banner's one safety message. Returning Err here would make the
        // frontend clear the banner and hide the fact that we refuse to write.
        let dir = tempdir();
        let path = dir.join("models.json");
        std::fs::write(&path, "{ broken").unwrap();
        assert_eq!(drift(&path, &[model("a")]).unwrap(), vec![DriftKind::Unparseable]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn client_added_fields_are_not_drift() {
        // The client normalises entries on read (`disabled`, `tags`) and may
        // attach its own keys. A sync preserves none of them eagerly, but it
        // must not call them stale either: otherwise every save by the client
        // would trigger a heal pass that changes nothing, forever.
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a")]).unwrap();

        let mut doc: Value = store::read_json(&path).unwrap().unwrap();
        doc[0]["disabled"] = json!(true);
        doc[0]["tags"] = json!(["custom", "client-added"]);
        doc[0]["someFutureField"] = json!({"nested": 1});
        write(&path, &doc);

        assert!(drift(&path, &[model("a")]).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn capability_changes_are_stale_fields() {
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a")]).unwrap();

        let mut changed = model("a");
        changed.supports_reasoning = false;
        changed.reasoning_efforts.clear();
        assert_eq!(drift(&path, &[changed]).unwrap(), vec![DriftKind::StaleFields]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_client_encoded_api_key_is_not_drift() {
        // The client may encrypt apiKey; a sync leaves it alone by design, so
        // drift must not report a difference it will never fix.
        let dir = tempdir();
        let path = dir.join("models.json");
        sync(&path, &[model("a")]).unwrap();

        let mut doc: Value = store::read_json(&path).unwrap().unwrap();
        doc[0]["apiKey"] = json!({"__vault": "ciphertext"});
        write(&path, &doc);

        assert!(drift(&path, &[model("a")]).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_drift_report_is_cleared_by_the_sync_it_suggests() {
        // The invariant behind the banner: every kind we report is something a
        // sync actually repairs. Catches a future kind being added to the
        // detector but not to the writer.
        let dir = tempdir();
        let path = dir.join("models.json");
        let wanted = vec![model("a")];

        // Each case starts drifted under `wanted` in a different way: absent,
        // empty, a stale managed entry, and one too many.
        let cases = vec![
            json!(null),
            json!([]),
            json!([{"id": "gone", "vendor": "Sluice", "url": "http://127.0.0.1:1/x"}]),
            json!([model("a").to_json(), model("b").to_json()]),
        ];

        for before in cases {
            if before.is_null() {
                std::fs::remove_file(&path).ok();
            } else {
                write(&path, &before);
            }
            let kinds = drift(&path, &wanted).unwrap();
            assert!(!kinds.is_empty(), "case {before} should start drifted");
            sync(&path, &wanted).unwrap();
            assert!(
                drift(&path, &wanted).unwrap().is_empty(),
                "sync left drift behind after reporting {kinds:?} for {before}"
            );
        }
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn managed_detection_requires_vendor_and_loopback() {
        assert!(is_managed(&json!({"vendor": "Sluice", "url": "http://127.0.0.1:1/x"})));
        assert!(is_managed(&json!({"vendor": "Sluice", "url": "http://localhost:1/x"})));
        assert!(!is_managed(&json!({"vendor": "Sluice", "url": "https://remote/x"})));
        assert!(!is_managed(&json!({"vendor": "Other", "url": "http://127.0.0.1:1/x"})));
        assert!(!is_managed(&json!({"vendor": "Sluice"})));
    }

    #[test]
    fn reports_duplicate_ids_without_resolving_them() {
        let dir = tempdir();
        let path = dir.join("models.json");
        // A leftover entry from another tool shares the id we are about to add.
        let foreign = json!({
            "id": "a",
            "vendor": "OpenCode Go",
            "url": "http://127.0.0.1:8919/v1/chat/completions"
        });
        write(&path, &json!([foreign]));

        let report = sync(&path, &[model("a")]).unwrap();

        assert_eq!(report.duplicate_ids.len(), 1);
        let (id, vendors) = &report.duplicate_ids[0];
        assert_eq!(id, "a");
        assert!(vendors.contains(&"OpenCode Go".to_string()));
        assert!(vendors.contains(&"Sluice".to_string()));

        // Both entries still exist: resolving this is the user's decision.
        let doc: Value = store::read_json(&path).unwrap().unwrap();
        assert_eq!(doc.as_array().unwrap().len(), 2);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn unique_ids_report_no_duplicates() {
        let dir = tempdir();
        let path = dir.join("models.json");
        let report = sync(&path, &[model("a"), model("b")]).unwrap();
        assert!(report.duplicate_ids.is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn user_entry_with_same_id_is_untouched() {
        let dir = tempdir();
        let path = dir.join("models.json");
        let user = json!({"id": "a", "vendor": "Custom", "url": "https://x/v1"});
        write(&path, &json!([user]));

        let report = sync(&path, &[model("a")]).unwrap();
        assert_eq!(report.preserved, 1);
        assert_eq!(report.added, 1);

        let doc: Value = store::read_json(&path).unwrap().unwrap();
        assert_eq!(doc.as_array().unwrap().len(), 2);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn empty_client_path_means_auto_detect() {
        assert_eq!(normalize_client_path(""), None);
        assert_eq!(normalize_client_path("   "), None);
    }

    #[test]
    fn tilde_expands_to_the_home_directory() {
        let home = dirs::home_dir().expect("tests need a home directory");
        assert_eq!(normalize_client_path("~"), Some(home.clone()));
        assert_eq!(
            normalize_client_path("~/.workbuddy/models.json"),
            Some(home.join(".workbuddy").join("models.json"))
        );
    }

    #[test]
    fn absolute_paths_pass_through_verbatim() {
        let p = if cfg!(windows) { r"C:\Users\me\.workbuddy\models.json" } else { "/tmp/m/models.json" };
        assert_eq!(normalize_client_path(p), Some(PathBuf::from(p)));
    }

    #[test]
    fn relative_paths_are_rejected_so_we_never_write_into_the_cwd() {
        // A bare `Library/...` style relative path would land next to whatever
        // directory the process happened to start in.
        assert_eq!(normalize_client_path(".workbuddy/models.json"), None);
        assert_eq!(normalize_client_path("models.json"), None);
        // Drive-relative on Windows: `C:foo` means "foo under the current
        // directory of drive C", which is exactly the cwd hazard again.
        assert_eq!(normalize_client_path(r"C:models.json"), None);
    }

    #[test]
    fn a_path_from_another_os_is_kept() {
        // A config carried between machines must not lose its target just
        // because the separator does not match the host. On Windows
        // `Path::is_absolute()` is false for this string, which is precisely
        // why the check cannot be built on it.
        let mac = "/Users/someone/.workbuddy/models.json";
        assert_eq!(normalize_client_path(mac), Some(PathBuf::from(mac)));

        let win = r"D:\Sluice\models.json";
        assert_eq!(normalize_client_path(win), Some(PathBuf::from(win)));

        // UNC share: rooted on any Windows host, and meaningful to keep even
        // when configured from macOS.
        let unc = r"\\server\share\.workbuddy\models.json";
        assert_eq!(normalize_client_path(unc), Some(PathBuf::from(unc)));
    }
}
