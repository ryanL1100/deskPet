//! 运行日志（环形缓冲），供内置日志面板展示协议调试信息。

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize)]
pub struct LogEntry {
    pub ts: String,
    pub level: String,
    pub source: String,
    pub message: String,
}

pub struct LogStore {
    entries: Mutex<VecDeque<LogEntry>>,
    cap: usize,
}

impl LogStore {
    pub fn new(cap: usize) -> Self {
        Self {
            entries: Mutex::new(VecDeque::with_capacity(cap)),
            cap,
        }
    }

    pub fn push(&self, level: &str, source: &str, message: impl Into<String>) -> LogEntry {
        let entry = LogEntry {
            ts: chrono::Local::now().format("%H:%M:%S%.3f").to_string(),
            level: level.to_string(),
            source: source.to_string(),
            message: message.into(),
        };
        let mut guard = self.entries.lock().unwrap();
        if guard.len() == self.cap {
            guard.pop_front();
        }
        guard.push_back(entry.clone());
        entry
    }

    pub fn list(&self) -> Vec<LogEntry> {
        self.entries.lock().unwrap().iter().cloned().collect()
    }

    pub fn clear(&self) {
        self.entries.lock().unwrap().clear();
    }
}
