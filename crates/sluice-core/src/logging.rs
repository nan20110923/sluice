//! In-memory ring buffer and rotating file log.
//!
//! Records metadata only: no headers, no bodies, no query strings, no keys
//! (design Q7). The GUI reads the ring; the file is for post-hoc inspection.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// One request record.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub at: String,
    pub level: String,
    pub method: String,
    pub path: String,
    pub status: u16,
    pub elapsed_ms: u64,
    pub profile_id: String,
    pub model: Option<String>,
    pub session_prefix: String,
    pub request_bytes: u64,
    pub response_bytes: Option<u64>,
    pub error: Option<String>,
}

/// Ring + file sink shared between the proxy and the GUI.
#[derive(Clone)]
pub struct LogBuffer {
    inner: Arc<Mutex<VecDeque<LogEntry>>>,
    capacity: usize,
    file: Option<Arc<FileSink>>,
}

struct FileSink {
    path: PathBuf,
    max_bytes: u64,
    keep: usize,
    state: Mutex<u64>,
}

impl LogBuffer {
    pub fn in_memory(capacity: usize) -> Self {
        Self { inner: Arc::new(Mutex::new(VecDeque::with_capacity(capacity))), capacity, file: None }
    }

    /// Buffer plus a rotating file at `path`.
    pub fn with_file(capacity: usize, path: impl Into<PathBuf>, max_bytes: u64, keep: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(VecDeque::with_capacity(capacity))),
            capacity,
            file: Some(Arc::new(FileSink {
                path: path.into(),
                max_bytes,
                keep,
                state: Mutex::new(0),
            })),
        }
    }

    pub fn push(&self, entry: LogEntry) {
        let json_line = serde_json::to_string(&entry).ok();

        {
            let mut ring = self.inner.lock().unwrap();
            if ring.len() == self.capacity {
                ring.pop_front();
            }
            ring.push_back(entry);
        }

        if let (Some(sink), Some(line)) = (&self.file, json_line) {
            sink.append(&line);
        }
    }

    /// Most recent `limit` entries, oldest first.
    pub fn recent(&self, limit: usize) -> Vec<LogEntry> {
        let ring = self.inner.lock().unwrap();
        let skip = ring.len().saturating_sub(limit);
        ring.iter().skip(skip).cloned().collect()
    }

    pub fn all(&self) -> Vec<LogEntry> {
        self.inner.lock().unwrap().iter().cloned().collect()
    }

    pub fn clear(&self) {
        self.inner.lock().unwrap().clear();
    }

    pub fn len(&self) -> usize {
        self.inner.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl FileSink {
    fn append(&self, line: &str) {
        let Ok(mut size) = self.state.lock() else {
            return;
        };

        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let add = line.len() as u64 + 1;
        if *size + add > self.max_bytes {
            self.rotate(&mut size);
        }

        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = writeln!(f, "{line}");
            *size += add;
        }
    }

    fn rotate(&self, size: &mut std::sync::MutexGuard<'_, u64>) {
        // proxy.log -> proxy.log.1 -> proxy.log.2 ...
        for index in (1..self.keep).rev() {
            let from = self.numbered(index);
            let to = self.numbered(index + 1);
            let _ = std::fs::rename(from, to);
        }
        let _ = std::fs::rename(&self.path, self.numbered(1));
        **size = 0;
    }

    fn numbered(&self, index: usize) -> PathBuf {
        let name = self
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("proxy.log");
        self.path.with_file_name(format!("{name}.{index}"))
    }
}

/// ISO-8601 UTC timestamp without pulling in a date library.
pub fn now_iso() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs();
    let millis = now.subsec_millis();

    let (year, month, day) = civil_from_days((secs / 86_400) as i64);
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}.{millis:03}Z")
}

/// Howard Hinnant's days-to-civil conversion.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Export entries as JSONL.
pub fn export_jsonl(entries: &[LogEntry], path: &Path) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::File::create(path)?;
    for entry in entries {
        let line = serde_json::to_string(entry).map_err(std::io::Error::other)?;
        writeln!(file, "{line}")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(status: u16) -> LogEntry {
        LogEntry {
            at: now_iso(),
            level: "info".into(),
            method: "POST".into(),
            path: "/v1/chat/completions".into(),
            status,
            elapsed_ms: 5,
            profile_id: "p".into(),
            model: Some("m".into()),
            session_prefix: "sluice-".into(),
            request_bytes: 100,
            response_bytes: Some(200),
            error: None,
        }
    }

    #[test]
    fn ring_drops_oldest_first() {
        let buf = LogBuffer::in_memory(3);
        for i in 0..5 {
            buf.push(entry(200 + i));
        }
        let recent = buf.recent(10);
        assert_eq!(recent.len(), 3);
        assert_eq!(recent[0].status, 202);
        assert_eq!(recent[2].status, 204);
    }

    #[test]
    fn recent_returns_tail() {
        let buf = LogBuffer::in_memory(10);
        for i in 0..5 {
            buf.push(entry(200 + i));
        }
        let recent = buf.recent(2);
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[1].status, 204);
    }

    #[test]
    fn clear_empties_buffer() {
        let buf = LogBuffer::in_memory(10);
        buf.push(entry(200));
        buf.clear();
        assert!(buf.is_empty());
    }

    #[test]
    fn file_sink_rotates() {
        let dir = std::env::temp_dir().join(format!("sluice-log-{}", uuid::Uuid::new_v4()));
        let path = dir.join("proxy.log");
        let buf = LogBuffer::with_file(10, &path, 300, 3);

        for _ in 0..10 {
            buf.push(entry(200));
        }

        assert!(path.exists(), "live log must exist");
        assert!(path.with_file_name("proxy.log.1").exists(), "rotation must produce .1");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn iso_format_shape() {
        let s = now_iso();
        assert_eq!(s.len(), 24, "expected YYYY-MM-DDTHH:MM:SS.mmmZ, got {s}");
        assert!(s.ends_with('Z'));
        assert_eq!(&s[4..5], "-");
        assert_eq!(&s[10..11], "T");
    }

    #[test]
    fn export_writes_one_line_per_entry() {
        let dir = std::env::temp_dir().join(format!("sluice-exp-{}", uuid::Uuid::new_v4()));
        let path = dir.join("out.jsonl");
        export_jsonl(&[entry(200), entry(500)], &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().count(), 2);
        for line in text.lines() {
            serde_json::from_str::<LogEntry>(line).unwrap();
        }
        std::fs::remove_dir_all(dir).ok();
    }
}
