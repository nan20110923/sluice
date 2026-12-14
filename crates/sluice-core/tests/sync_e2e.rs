//! End-to-end check for the "machine that never synced" path.
//!
//! Written against the real `drift`/`sync` pair rather than their unit tests,
//! because the failure this guards against lives in how they are *sequenced*
//! by the watcher: an absent file produced no events, so nothing asked for a
//! sync, and the client stayed unconfigured.

use std::path::PathBuf;

use serde_json::json;
use sluice_core::client_sync::{self, DriftKind, ManagedModel};

fn managed(id: &str) -> ManagedModel {
    ManagedModel {
        id: id.into(),
        name: "Sluice".into(),
        url: "http://127.0.0.1:8800/v1/chat/completions".into(),
        token: "sk-sluice-test".into(),
        max_input_tokens: Some(1000),
        max_output_tokens: Some(500),
        supports_tool_call: true,
        supports_images: false,
        supports_reasoning: false,
        reasoning_efforts: Vec::new(),
    }
}

fn sandbox() -> PathBuf {
    let p = std::env::temp_dir().join(format!("sluice-e2e-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&p).unwrap();
    p
}

#[test]
fn a_never_configured_machine_gets_its_file_built() {
    let dir = sandbox();
    let path = dir.join("models.json");
    assert!(!path.exists(), "precondition: nothing on disk");

    // What the watcher now does on bind: ask, then act on the answer.
    let kinds = client_sync::drift(&path, &[managed("m1")]).unwrap();
    assert_eq!(kinds, vec![DriftKind::Missing], "an absent file must ask for a sync");

    client_sync::sync(&path, &[managed("m1")]).unwrap();
    assert!(path.exists(), "the file must exist after the sync it asked for");

    let doc: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(doc.as_array().unwrap().len(), 1);
    assert!(client_sync::drift(&path, &[managed("m1")]).unwrap().is_empty());
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_never_configured_machine_with_nothing_selected_stays_untouched() {
    let dir = sandbox();
    let path = dir.join("models.json");

    assert!(client_sync::drift(&path, &[]).unwrap().is_empty());
    let report = client_sync::sync(&path, &[]).unwrap();
    assert!(report.unchanged);
    assert!(!path.exists(), "no selections must not create a file");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn the_users_own_models_survive_the_first_automatic_sync() {
    // The worst outcome on a new machine is overwriting models the user
    // already had. The first sync must merge, not replace.
    let dir = sandbox();
    let path = dir.join("models.json");
    let theirs = json!({
        "id": "gpt-6.1-sol",
        "vendor": "Custom",
        "url": "https://mdkj.lol/v1",
        "apiKey": "sk-theirs",
        "somethingWeDoNotKnow": {"keep": [1, 2, 3]}
    });
    std::fs::write(&path, serde_json::to_string_pretty(&json!([theirs])).unwrap()).unwrap();

    client_sync::sync(&path, &[managed("m1")]).unwrap();

    let doc: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let arr = doc.as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0], theirs, "the user's entry must be byte-identical");
    std::fs::remove_dir_all(dir).ok();
}
