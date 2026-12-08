//! Durable JSON storage with atomic writes and restrictive permissions.
//!
//! Every file Sluice owns is written the same way: serialize, write a sibling
//! temp file, fsync, rename, fsync the directory. A crash or power loss leaves
//! either the old file or the new one, never a truncated hybrid.

use std::io::Write;
use std::path::{Path, PathBuf};

/// 0600 on Unix; ignored elsewhere.
#[cfg(unix)]
pub const FILE_MODE: u32 = 0o600;

/// Failure modes that callers need to distinguish.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("failed to read {path}: {source}")]
    Read { path: PathBuf, source: std::io::Error },

    #[error("failed to parse {path}: {source}")]
    Parse { path: PathBuf, source: serde_json::Error },

    #[error("failed to write {path}: {source}")]
    Write { path: PathBuf, source: std::io::Error },

    #[error("failed to serialize: {0}")]
    Serialize(#[from] serde_json::Error),
}

/// Read and parse JSON from `path`. A missing file yields `Ok(None)`.
pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>, StoreError> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => return Err(StoreError::Read { path: path.to_path_buf(), source }),
    };
    let value = serde_json::from_str(&text)
        .map_err(|source| StoreError::Parse { path: path.to_path_buf(), source })?;
    Ok(Some(value))
}

/// Atomically replace `path` with `value` as pretty-printed JSON.
pub fn write_json<T: serde::Serialize>(path: &Path, value: &T) -> Result<(), StoreError> {
    let bytes = serde_json::to_vec_pretty(value)?;
    write_bytes(path, &bytes)
}

/// Atomically replace `path` with raw bytes.
pub fn write_bytes(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)
        .map_err(|source| StoreError::Write { path: parent.to_path_buf(), source })?;

    let temp = temp_path(path);
    {
        let mut file = std::fs::File::create(&temp)
            .map_err(|source| StoreError::Write { path: temp.clone(), source })?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::Permissions::from_mode(FILE_MODE);
            file.set_permissions(mode)
                .map_err(|source| StoreError::Write { path: temp.clone(), source })?;
        }

        file.write_all(bytes)
            .map_err(|source| StoreError::Write { path: temp.clone(), source })?;
        file.sync_all()
            .map_err(|source| StoreError::Write { path: temp.clone(), source })?;
    }

    std::fs::rename(&temp, path)
        .map_err(|source| StoreError::Write { path: path.to_path_buf(), source })?;

    // Persist the rename itself, so a crash cannot resurrect the old inode name.
    if let Ok(dir) = std::fs::File::open(parent) {
        let _ = dir.sync_all();
    }
    Ok(())
}

fn temp_path(path: &Path) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("tmp");
    path.with_file_name(format!(".{name}.{nanos}.tmp"))
}

/// Ensure a directory exists with 0700.
pub fn ensure_private_dir(path: &Path) -> Result<(), StoreError> {
    std::fs::create_dir_all(path)
        .map_err(|source| StoreError::Write { path: path.to_path_buf(), source })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir() -> PathBuf {
        let p = std::env::temp_dir().join(format!("sluice-store-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn missing_file_is_none() {
        let dir = tempdir();
        let got: Option<serde_json::Value> = read_json(&dir.join("nope.json")).unwrap();
        assert!(got.is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn roundtrips_json() {
        let dir = tempdir();
        let path = dir.join("config.json");
        let value = serde_json::json!({"a": 1, "b": ["x"]});
        write_json(&path, &value).unwrap();
        let back: serde_json::Value = read_json(&path).unwrap().unwrap();
        assert_eq!(back, value);
        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn written_file_is_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempdir();
        let path = dir.join("secret.json");
        write_json(&path, &serde_json::json!({"k": "v"})).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn invalid_json_reports_parse_error() {
        let dir = tempdir();
        let path = dir.join("bad.json");
        std::fs::write(&path, "{not json").unwrap();
        let err = read_json::<serde_json::Value>(&path).unwrap_err();
        assert!(matches!(err, StoreError::Parse { .. }));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn no_temp_files_left_behind() {
        let dir = tempdir();
        let path = dir.join("x.json");
        write_json(&path, &serde_json::json!({"n": 1})).unwrap();
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp files remained: {leftovers:?}");
        std::fs::remove_dir_all(dir).ok();
    }
}
